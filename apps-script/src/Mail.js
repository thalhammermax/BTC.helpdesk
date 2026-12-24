/**
 * Email helpers: subject/ticket tags, quoted-reply stripping, loop detection, parsing Gmail API
 * messages and building MIME for outgoing mail. Uses only Utilities (base64 / charsets).
 */
const Mail = {
  REPLY_MARKER: '##- Please type your reply above this line -##',

  ticketTag(id) {
    return '[' + Settings.ref(id) + ']';
  },

  /**
   * Finds the ticket a subject line refers to: "[BTC-26-007]", a bare "BTC-26-007", or an old Jira key
   * like "BTC-123" (replies to Jira emails). Returns the ticket's internal id, or undefined.
   */
  extractTicketId(subject) {
    const s = String(subject || '');
    const p = Settings.get().ticketPrefix || '';
    const pre = p ? p.replace(/[^A-Za-z0-9]/g, '') + '-' : '';
    const year = new RegExp('(?:^|[^A-Za-z0-9])(' + pre + '\\d{2}-\\d{1,6})(?![0-9-])', 'i').exec(s);
    if (year) {
      const t = Refs.resolve(year[1]);
      if (t) return t.id;
    }
    if (pre) {
      const jira = new RegExp('(?:^|[^A-Za-z0-9])(' + pre + '\\d+)(?![0-9-])', 'i').exec(s);
      if (jira) {
        const t = Refs.resolve(jira[1]);
        if (t) return t.id;
      }
    }
    return undefined;
  },

  /** Removes "Re:", "Fwd:" prefixes and the ticket tag. */
  cleanSubject(subject) {
    let s = String(subject || '').trim();
    let prev;
    do {
      prev = s;
      s = s.replace(/^\s*(re|fw|fwd|aw|sv|antw)\s*(\[\d+\])?\s*:\s*/i, '');
      s = s.replace(/\[(?:ticket\s*)?#\d+\]\s*/i, '');
      s = s.replace(/\[(?:[A-Za-z][A-Za-z0-9]{0,9}-)?\d{2}-\d+\]\s*/, '');
    } while (s !== prev);
    return s.trim() || '(no subject)';
  },

  quoteHeaders() {
    return [
      new RegExp('^.*' + Rules.escape(Mail.REPLY_MARKER) + '.*$', 'm'),
      /^-{2,}\s*Original Message\s*-{2,}\s*$/im,
      /^_{10,}\s*$/m,
      /^On .{1,200}(\n.{0,200})?wrote:\s*$/m,
      /^From:\s.+\n(Sent|Date):\s.+/im,
    ];
  },

  /** Strip quoted history from a reply so only the new text is kept. */
  stripQuotedReply(text) {
    if (!text) return '';
    let body = String(text).replace(/\r\n/g, '\n');
    let cut = body.length;
    for (const re of Mail.quoteHeaders()) {
      const m = re.exec(body);
      if (m && m.index > 0 && m.index < cut) cut = m.index;
    }
    body = body.slice(0, cut);
    const lines = body.split('\n');
    while (lines.length && (/^\s*>/.test(lines[lines.length - 1]) || !lines[lines.length - 1].trim())) lines.pop();
    return lines.join('\n').trim();
  },

  /** Auto-replies, bounces and bulk mail must not create tickets (prevents mail loops). */
  isAutomated(headers, subject, from) {
    const get = (k) => String(headers[k] || '').toLowerCase();
    const autoSubmitted = get('auto-submitted');
    if (autoSubmitted && autoSubmitted !== 'no') return true;
    if (get('x-autoreply') || get('x-autorespond') || get('x-auto-response-suppress').indexOf('all') >= 0) return true;
    if (['bulk', 'junk', 'list', 'auto_reply'].indexOf(get('precedence')) >= 0) return true;
    if (get('x-helpdesk-ticket')) return true;
    if (/^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/i.test(from || '')) return true;
    if (/^(automatic reply|auto(matic)?[- ]?reply|out of (the )?office|undeliverable|delivery status notification)/i.test(String(subject || '').trim()))
      return true;
    return false;
  },

  referencedIds(inReplyTo, references) {
    const all = (inReplyTo || '') + ' ' + (references || '');
    const found = all.match(/<[^<>\s]+>/g) || [];
    return found.filter((v, i) => found.indexOf(v) === i);
  },

  htmlToText(html) {
    return String(html || '')
      .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/g, ' ')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&amp;/g, '&')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  },

  escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  },

  /** Parse "Name <a@b.c>, other@x.y" into [{email, name}]. */
  parseAddressList(value) {
    const out = [];
    const s = String(value || '');
    let cur = '';
    let quoted = false;
    let angle = 0;
    const push = () => {
      const part = cur.trim();
      cur = '';
      if (!part) return;
      const m = /^(.*)<([^<>]+)>\s*$/.exec(part);
      let email;
      let name = '';
      if (m) {
        email = m[2].trim();
        name = m[1].trim().replace(/^"|"$/g, '').replace(/\\"/g, '"').trim();
      } else {
        email = part.replace(/^mailto:/i, '');
      }
      if (/^[^\s@]+@[^\s@]+$/.test(email)) out.push({ email: email.toLowerCase(), name: Mail.decodeWords(name) });
    };
    for (const ch of s) {
      if (ch === '"') quoted = !quoted;
      if (!quoted && ch === '<') angle++;
      if (!quoted && ch === '>') angle = Math.max(0, angle - 1);
      if (ch === ',' && !quoted && !angle) push();
      else cur += ch;
    }
    push();
    return out;
  },

  /** Decode RFC 2047 encoded words (Gmail usually decodes headers already; this is a safety net). */
  decodeWords(s) {
    return String(s || '').replace(/=\?([^?]+)\?([bqBQ])\?([^?]*)\?=/g, (all, charset, enc, text) => {
      try {
        let bytes;
        if (enc.toUpperCase() === 'B') bytes = Utilities.base64Decode(text);
        else {
          const q = text.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (x, h) => String.fromCharCode(parseInt(h, 16)));
          bytes = [];
          for (let i = 0; i < q.length; i++) bytes.push(q.charCodeAt(i));
        }
        return Utilities.newBlob(bytes).getDataAsString(charset);
      } catch (e) {
        return all;
      }
    });
  },

  /** The Gmail advanced service returns `data` either as a base64url string or as a byte array. */
  bytesOf(data) {
    if (data == null || data === '') return [];
    if (typeof data === 'string') return Utilities.base64DecodeWebSafe(data.replace(/\s+/g, ''));
    return Array.prototype.slice.call(data);
  },

  decodeBody(data, charset) {
    if (!data || !data.length) return '';
    const bytes = Mail.bytesOf(data);
    try {
      return Utilities.newBlob(bytes).getDataAsString(charset || 'UTF-8');
    } catch (e) {
      return Utilities.newBlob(bytes).getDataAsString('UTF-8');
    }
  },

  /** Turn a Gmail API message (format=full) into a plain object. Attachment data is fetched later. */
  parseGmailMessage(msg) {
    const headers = {};
    const top = (msg.payload && msg.payload.headers) || [];
    for (const h of top) {
      const k = h.name.toLowerCase();
      headers[k] = headers[k] ? headers[k] + ' ' + h.value : h.value;
    }
    const result = {
      id: msg.id,
      threadId: msg.threadId,
      headers,
      subject: Mail.decodeWords(headers.subject || ''),
      from: Mail.parseAddressList(headers['reply-to'] && /mailer|noreply/i.test(headers.from || '') ? headers['reply-to'] : headers.from)[0],
      to: Mail.parseAddressList(headers.to),
      cc: Mail.parseAddressList(headers.cc),
      messageId: (headers['message-id'] || '').trim(),
      inReplyTo: headers['in-reply-to'] || '',
      references: headers.references || '',
      text: '',
      html: '',
      attachments: [],
    };
    const walk = (part) => {
      const partHeaders = {};
      for (const h of part.headers || []) partHeaders[h.name.toLowerCase()] = h.value;
      const type = (part.mimeType || '').toLowerCase();
      const ctype = partHeaders['content-type'] || '';
      const charset = (/charset="?([^";\s]+)"?/i.exec(ctype) || [])[1];
      const disposition = (partHeaders['content-disposition'] || '').toLowerCase();
      const body = part.body || {};
      if (part.parts && part.parts.length) {
        part.parts.forEach(walk);
        return;
      }
      if (part.filename || body.attachmentId || disposition.indexOf('attachment') === 0) {
        result.attachments.push({
          filename: part.filename || 'attachment',
          mimeType: part.mimeType || 'application/octet-stream',
          size: body.size || 0,
          attachmentId: body.attachmentId || null,
          data: body.attachmentId ? null : body.data || null,
          inline: !!partHeaders['content-id'] && disposition.indexOf('attachment') !== 0,
        });
        return;
      }
      if (type === 'text/plain' && !result.text) result.text = Mail.decodeBody(body.data, charset);
      else if (type === 'text/html' && !result.html) result.html = Mail.decodeBody(body.data, charset);
    };
    if (msg.payload) walk(msg.payload);
    if (!result.text && result.html) result.text = Mail.htmlToText(result.html);
    return result;
  },

  encodeHeader(value) {
    const v = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ');
    if (/^[\x20-\x7e]*$/.test(v)) return v;
    return '=?UTF-8?B?' + Utilities.base64Encode(v, Utilities.Charset.UTF_8) + '?=';
  },

  formatAddress(email, name) {
    if (!name) return email;
    const n = String(name).replace(/[\r\n"]/g, '');
    return (/^[\x20-\x7e]*$/.test(n) ? '"' + n + '"' : Mail.encodeHeader(n)) + ' <' + email + '>';
  },

  wrap76(b64) {
    return b64.replace(/(.{76})/g, '$1\r\n');
  },

  /**
   * Build an RFC 822 message. opts: {from, fromName, to[], cc[], subject, text, html, inReplyTo,
   * references[], headers{}, attachments[{name, mimeType, base64}]}
   */
  buildMime(opts) {
    const boundary = (p) => '----=_hd_' + p + '_' + Utilities.getUuid().replace(/-/g, '');
    const lines = [];
    lines.push('MIME-Version: 1.0');
    lines.push('From: ' + Mail.formatAddress(opts.from, opts.fromName));
    if (opts.to && opts.to.length) lines.push('To: ' + opts.to.join(', '));
    if (opts.cc && opts.cc.length) lines.push('Cc: ' + opts.cc.join(', '));
    if (opts.replyTo) lines.push('Reply-To: ' + opts.replyTo);
    lines.push('Subject: ' + Mail.encodeHeader(opts.subject));
    if (opts.inReplyTo) lines.push('In-Reply-To: ' + opts.inReplyTo);
    if (opts.references && opts.references.length) lines.push('References: ' + opts.references.join(' '));
    for (const k of Object.keys(opts.headers || {})) lines.push(k + ': ' + Mail.encodeHeader(opts.headers[k]));

    const textPart = (type, content) =>
      ['Content-Type: ' + type + '; charset=UTF-8', 'Content-Transfer-Encoding: base64', '', Mail.wrap76(Utilities.base64Encode(content || '', Utilities.Charset.UTF_8))].join(
        '\r\n',
      );
    const alt = boundary('alt');
    const altBody = ['Content-Type: multipart/alternative; boundary="' + alt + '"', '', '--' + alt, textPart('text/plain', opts.text), '--' + alt, textPart('text/html', opts.html || Mail.escapeHtml(opts.text).replace(/\n/g, '<br>')), '--' + alt + '--'].join('\r\n');

    const atts = opts.attachments || [];
    if (!atts.length) return lines.concat([altBody]).join('\r\n');
    const mixed = boundary('mix');
    const parts = ['Content-Type: multipart/mixed; boundary="' + mixed + '"', '', '--' + mixed, altBody];
    for (const a of atts) {
      const name = Mail.encodeHeader(a.name).replace(/"/g, '');
      parts.push('--' + mixed);
      parts.push(
        ['Content-Type: ' + (a.mimeType || 'application/octet-stream') + '; name="' + name + '"', 'Content-Disposition: attachment; filename="' + name + '"', 'Content-Transfer-Encoding: base64', '', Mail.wrap76(a.base64)].join('\r\n'),
      );
    }
    parts.push('--' + mixed + '--');
    return lines.concat(parts).join('\r\n');
  },
};
