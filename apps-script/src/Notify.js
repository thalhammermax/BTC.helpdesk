/** Outgoing email: sent from the help desk mailbox through the Gmail API so threading headers can be set. */
const Outbound = {
  /** Sent messages, for tests and debugging within one execution. */
  log: [],

  /**
   * opts: {to[], cc[], subject, text, html, ticket, automated, attachments[{name,mimeType,base64}]}
   * Returns the RFC Message-ID of the sent mail (stored for threading), or ''.
   */
  send(opts) {
    const settings = Settings.get();
    const mailbox = Settings.mailbox();
    const clean = (list) => {
      const out = [];
      for (const e of list || []) {
        const v = Users.normalize(e);
        if (v && Settings.ownAddresses().indexOf(v) < 0 && out.indexOf(v) < 0) out.push(v);
      }
      return out;
    };
    const to = clean(opts.to);
    const cc = clean(opts.cc).filter((e) => to.indexOf(e) < 0);
    if (!to.length && !cc.length) return '';
    const t = opts.ticket;
    const refs = t ? (t.refs || []).slice(-10) : [];
    const headers = {};
    if (t) headers['X-Helpdesk-Ticket'] = String(t.id);
    if (opts.automated) {
      headers['Auto-Submitted'] = 'auto-generated';
      headers['X-Auto-Response-Suppress'] = 'All';
    }
    const mime = Mail.buildMime({
      from: mailbox,
      fromName: settings.mailFromName,
      // If Gmail ever falls back to the script account's address, replies still reach the help desk.
      replyTo: mailbox !== Settings.scriptAccount() ? mailbox : '',
      to,
      cc,
      subject: opts.subject,
      text: opts.text,
      html: opts.html,
      inReplyTo: refs[refs.length - 1],
      references: refs,
      headers,
      attachments: opts.attachments,
    });
    const raw = Utilities.base64EncodeWebSafe(mime, Utilities.Charset.UTF_8);
    let res;
    try {
      res = Gmail.Users.Messages.send(t && t.gmailThreadId ? { raw, threadId: t.gmailThreadId } : { raw }, 'me');
    } catch (e) {
      if (!(t && t.gmailThreadId)) throw e;
      res = Gmail.Users.Messages.send({ raw }, 'me'); // thread may have been deleted
    }
    Outbound.log.push({ to, cc, subject: opts.subject, mime, id: res.id });
    let messageId = '';
    try {
      const meta = Gmail.Users.Messages.get('me', res.id, { format: 'metadata', metadataHeaders: ['Message-ID'] });
      const h = (meta.payload.headers || []).find((x) => x.name.toLowerCase() === 'message-id');
      messageId = h ? h.value : '';
    } catch (e) {
      console.warn('Could not read Message-ID of sent mail: ' + e);
    }
    if (t) {
      const patch = {};
      if (messageId) patch.refs = (t.refs || []).concat([messageId]).slice(-20);
      if (!t.gmailThreadId && res.threadId) patch.gmailThreadId = res.threadId;
      if (Object.keys(patch).length) Object.assign(t, Db.table('Tickets').update(t.id, patch));
    }
    return messageId;
  },
};

/** Can the script account send as the help desk address? 'self' | 'accepted' | 'pending' | 'missing' | 'unknown' */
Outbound.sendAsStatus = function () {
  const addr = Settings.mailbox();
  if (addr === Settings.scriptAccount()) return 'self';
  try {
    const list = Gmail.Users.Settings.SendAs.list('me').sendAs || [];
    const found = list.find((x) => String(x.sendAsEmail).toLowerCase() === addr);
    return found ? (found.isPrimary ? 'accepted' : found.verificationStatus || 'accepted') : 'missing';
  } catch (e) {
    return 'unknown';
  }
};

const Notify = {
  /** Mail problems must never break ticket updates. */
  safe(fn) {
    try {
      return fn();
    } catch (e) {
      console.error('Notification failed: ' + (e && e.stack ? e.stack : e));
      return null;
    }
  },

  /** forRequester: link with a ticket token (opens without signing in) instead of the staff link. */
  layout(title, bodyText, ticket, footer, forRequester) {
    const esc = Mail.escapeHtml;
    const link = forRequester ? Links.url(ticket.id) : Settings.ticketUrl(ticket.id);
    const html =
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222">' +
      '<p style="color:#999;font-size:12px">' + esc(Mail.REPLY_MARKER) + '</p>' +
      '<h3 style="margin:0 0 12px">' + esc(title) + '</h3>' +
      '<div style="white-space:pre-wrap">' + esc(bodyText) + '</div>' +
      '<hr style="border:none;border-top:1px solid #ddd;margin:20px 0">' +
      '<p style="color:#777;font-size:12px">' + esc(footer) + '<br><a href="' + esc(link) + '">View ticket ' + Settings.ref(ticket.id) + '</a></p></div>';
    const text = Mail.REPLY_MARKER + '\n\n' + title + '\n\n' + bodyText + '\n\n--\n' + footer + '\n' + link;
    return { html, text };
  },

  subject(t, reply) {
    return (reply ? 'Re: ' : '') + Mail.ticketTag(t.id) + ' ' + t.subject;
  },

  firstName(name) {
    return String(name || '').split(/\s+/)[0] || 'there';
  },

  requesterCreated(t) {
    const body =
      'Hi ' + Notify.firstName(t.requesterName) + ',\n\nThanks for contacting us. Your ticket number is ' + Settings.ref(t.id) +
      '. Our team will get back to you shortly. You can reply to this email to add more information.';
    const m = Notify.layout('We received your request: ' + t.subject, body, t, 'Please keep the ticket number in the subject when replying.', true);
    return Outbound.send({ to: [t.requesterEmail], cc: t.watchers, subject: Notify.subject(t, false), text: m.text, html: m.html, ticket: t, automated: true });
  },

  requesterReply(t, msg, author) {
    const attachments = (msg.attachments || []).map((a) => {
      const blob = Files.blob(a.fileId);
      return { name: a.name, mimeType: a.mimeType, base64: Utilities.base64Encode(blob.getBytes()) };
    });
    const m = Notify.layout(author.name + ' replied', msg.body, t, 'Status: ' + t.status.replace('_', ' ').toLowerCase(), true);
    return Outbound.send({
      to: [t.requesterEmail],
      cc: (t.watchers || []).filter((e) => e !== author.email),
      subject: Notify.subject(t, true),
      text: m.text,
      html: m.html,
      ticket: t,
      attachments,
    });
  },

  requesterStatus(t, status) {
    const body =
      status === 'RESOLVED'
        ? 'We believe your request "' + t.subject + '" has been resolved. If anything is still wrong, just reply to this email and the ticket will be reopened.'
        : 'Your request "' + t.subject + '" has been closed. If you need more help, reply to this email to open a follow-up ticket.';
    const m = Notify.layout('Your ticket has been ' + status.toLowerCase(), body, t, 'Ticket ' + Settings.ref(t.id), true);
    return Outbound.send({ to: [t.requesterEmail], cc: t.watchers, subject: Notify.subject(t, true), text: m.text, html: m.html, ticket: t, automated: true });
  },

  /** kind: new | assigned | reply | note | sla */
  agents(t, kind, body, actorEmail) {
    let recipients = [];
    if (t.assigneeEmail) recipients = [t.assigneeEmail];
    else if (kind === 'new' || kind === 'reply' || kind === 'sla') {
      if (kind === 'new' && !Settings.get().notifyAgentsOnNew) return '';
      const team = t.teamId ? Db.table('Teams').get(t.teamId) : null;
      if (team && team.notifyEmail) recipients = [team.notifyEmail];
      else if (team) recipients = (team.members || []).filter(Assignment.isAssignable);
      else recipients = Users.agents().filter((u) => u.available).map((u) => u.email);
    }
    recipients = recipients.filter((e) => e && e !== actorEmail);
    if (!recipients.length) return '';
    const titles = {
      new: 'New ticket ' + Settings.ref(t.id) + ': ' + t.subject,
      assigned: 'Ticket ' + Settings.ref(t.id) + ' assigned to you: ' + t.subject,
      reply: t.requesterName + ' replied on ' + Settings.ref(t.id) + ': ' + t.subject,
      note: 'Internal note on ' + Settings.ref(t.id) + ': ' + t.subject,
      sla: 'SLA overdue on ' + Settings.ref(t.id) + ': ' + t.subject,
    };
    const footer = 'Priority: ' + t.priority.toLowerCase() + ' · Status: ' + t.status.replace('_', ' ').toLowerCase() + ' · From: ' + t.requesterName + ' <' + t.requesterEmail + '>';
    const m = Notify.layout(titles[kind], String(body || '').slice(0, 4000), t, footer);
    // Agent notifications are separate messages (not on the requester thread) and are marked automated.
    return Outbound.send({
      to: recipients,
      subject: '[Agent] ' + titles[kind] + ' ' + Mail.ticketTag(t.id),
      text: m.text.replace(Mail.REPLY_MARKER + '\n\n', ''),
      html: m.html,
      automated: true,
    });
  },
};
