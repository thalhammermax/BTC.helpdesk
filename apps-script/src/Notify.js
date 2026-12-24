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
        if (v && !Settings.isOwnAddress(v) && out.indexOf(v) < 0) out.push(v);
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
      replyTo: opts.replyTo || (mailbox !== Settings.scriptAccount() ? mailbox : ''),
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
  /** Who hears about an unassigned ticket: the team's alert address, its available members, or else every available agent. */
  teamRecipients(t) {
    const team = t.teamId ? Db.table('Teams').get(t.teamId) : null;
    if (team && team.notifyEmail) return [team.notifyEmail];
    const members = team ? (team.members || []).filter(Assignment.isAssignable) : [];
    return members.length ? members : Users.agents().filter((u) => u.available && u.active).map((u) => u.email);
  },

  /** The "always notify" list (default: the owners). */
  watchers() {
    const s = Settings.get();
    const list = s.alwaysNotify == null ? s.bootstrapAdmins.concat(SETUP_OWNERS.map(Users.normalize)) : s.alwaysNotify;
    return list.filter((e, i) => e && list.indexOf(e) === i);
  },

  /**
   * Email staff about a ticket. Returns the addresses emailed (so callers can avoid doubles).
   * skip: addresses not to email, e.g. the agent who did this themselves.
   */
  agents(t, kind, body, skip) {
    const skipList = [].concat(skip || []).filter(Boolean);
    let recipients = [];
    if (t.assigneeEmail) recipients = [t.assigneeEmail];
    else if (kind === 'new' || kind === 'reply' || kind === 'sla') {
      if (kind === 'new' && !Settings.get().notifyAgentsOnNew) return [];
      recipients = Notify.teamRecipients(t);
    }
    recipients = recipients.filter((e) => e && skipList.indexOf(e) < 0);
    if (!recipients.length) return [];
    const titles = {
      new: 'New ticket ' + Settings.ref(t.id) + ': ' + t.subject,
      assigned: 'Ticket ' + Settings.ref(t.id) + ' assigned to you: ' + t.subject,
      reply: t.requesterName + ' replied on ' + Settings.ref(t.id) + ': ' + t.subject,
      note: 'Internal note on ' + Settings.ref(t.id) + ': ' + t.subject,
      sla: 'SLA overdue on ' + Settings.ref(t.id) + ': ' + t.subject,
    };
    const footer = 'Priority: ' + t.priority.toLowerCase() + ' · Status: ' + t.status.replace('_', ' ').toLowerCase() + ' · From: ' + t.requesterName + ' <' + t.requesterEmail + '>';
    const m = Notify.staffLayout(titles[kind], t, footer, kind === 'new' || kind === 'assigned' ? '' : body);
    // Agent notifications are separate messages (not on the requester thread) and are marked automated.
    Notify.sendLogged(t, kind, recipients, {
      to: recipients,
      subject: '[Agent] ' + titles[kind] + ' ' + Mail.ticketTag(t.id),
      text: m.text,
      html: m.html,
      replyTo: Settings.taggedMailbox(t.id),
      automated: true,
    });
    return recipients;
  },

  /**
   * Staff email with the whole conversation, newest first (internal notes included and marked).
   * fallback: text to show if the ticket has no messages yet.
   */
  staffLayout(title, t, footer, fallback) {
    const esc = Mail.escapeHtml;
    const tz = Session.getScriptTimeZone();
    const when = (iso) => Utilities.formatDate(new Date(iso), tz, "EEE MMM d, yyyy 'at' h:mm a");
    let msgs = Tickets.messages(t.id).slice().sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    if (!msgs.length) msgs = [{ authorName: t.requesterName, authorEmail: t.requesterEmail, createdAt: t.createdAt, body: fallback || t.description || '', attachments: [] }];
    const MAX = 30000;
    let used = 0;
    let cut = 0;
    const shown = [];
    for (const m of msgs) {
      const body = String(m.body || '');
      if (shown.length && used + body.length > MAX) {
        cut = msgs.length - shown.length;
        break;
      }
      used += body.length;
      shown.push(m);
    }
    const link = Settings.ticketUrl(t.id);
    const files = (m) => ((m.attachments || []).length ? (m.attachments || []).map((a) => '📎 ' + a.name).join('   ') : '');
    const head = (m) => (m.authorName || m.authorEmail) + (m.internal ? ' (internal note)' : '') + ' · ' + when(m.createdAt);
    const htmlMsg = (m, i) =>
      '<div style="margin:0 0 12px;padding:10px 12px;border-radius:6px;' +
      (m.internal ? 'background:#fff8e1;border:1px solid #f0dc9b' : i === 0 ? 'background:#f2f7fd;border:1px solid #cfe0f5' : 'background:#fafafa;border:1px solid #e6e6e6') +
      '"><div style="font-size:12px;color:#666;margin-bottom:6px"><strong style="color:#222">' + esc(m.authorName || m.authorEmail) + '</strong>' +
      (m.internal ? ' <span style="color:#a06a00">· internal note</span>' : '') + ' · ' + esc(when(m.createdAt)) + (i === 0 && shown.length > 1 ? ' <span style="color:#2a78d6">· newest</span>' : '') +
      '</div><div style="white-space:pre-wrap">' + esc(m.body || '') + '</div>' +
      (files(m) ? '<div style="font-size:12px;color:#666;margin-top:6px">' + esc(files(m)) + '</div>' : '') + '</div>';
    const html =
      '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222">' +
      '<p style="color:#777;font-size:12px;margin:0 0 10px">Reply to this email to answer the requester, or <a href="' + esc(link) + '">open the ticket</a> to add an internal note.</p>' +
      '<h3 style="margin:0 0 12px">' + esc(title) + '</h3>' +
      shown.map(htmlMsg).join('') +
      (cut ? '<p style="color:#777;font-size:12px">' + cut + ' older message' + (cut > 1 ? 's' : '') + ' not shown.</p>' : '') +
      '<hr style="border:none;border-top:1px solid #ddd;margin:20px 0">' +
      '<p style="color:#777;font-size:12px">' + esc(footer) + '<br><a href="' + esc(link) + '">View ticket ' + Settings.ref(t.id) + '</a></p></div>';
    const text =
      title + '\n\n' +
      shown.map((m) => '--- ' + head(m) + ' ---\n' + (m.body || '') + (files(m) ? '\n' + files(m) : '')).join('\n\n') +
      (cut ? '\n\n(' + cut + ' older messages not shown)' : '') +
      '\n\n--\n' + footer + '\n' + link;
    return { html, text };
  },

  /** New ticket → everyone on the "always notify" list who hasn't already been emailed about it. */
  newTicketWatchers(t, alreadyEmailed, skip) {
    const done = [].concat(alreadyEmailed || [], skip || []);
    const to = Notify.watchers().filter((e) => done.indexOf(e) < 0);
    if (!to.length) return [];
    const who = t.assigneeEmail ? 'Assigned to ' + Users.displayName(t.assigneeEmail) : 'Not assigned yet';
    const m = Notify.staffLayout('New ticket ' + Settings.ref(t.id) + ': ' + t.subject, t, who + ' · Priority: ' + t.priority.toLowerCase() + ' · From: ' + t.requesterName + ' <' + t.requesterEmail + '>');
    Notify.sendLogged(t, 'new', to, {
      to,
      subject: '[Agent] New ticket ' + Settings.ref(t.id) + ': ' + t.subject + ' ' + Mail.ticketTag(t.id),
      text: m.text,
      html: m.html,
      replyTo: Settings.taggedMailbox(t.id),
      automated: true,
    });
    return to;
  },

  /** Send, and record the result in the Mail log so missing notifications can be traced. */
  sendLogged(t, kind, to, msg) {
    const row = { id: Db.newId(), at: Db.now(), gmailId: '', messageId: '', from: Settings.mailbox(), subject: msg.subject.slice(0, 300), ticketId: String(t.id) };
    try {
      const id = Outbound.send(msg);
      Db.table('MailLog').insert(Object.assign(row, { messageId: id || '', status: 'notified', note: kind + ' → ' + to.join(', ') }));
      return id;
    } catch (e) {
      Db.table('MailLog').insert(Object.assign(row, { status: 'notify-failed', note: (kind + ' → ' + to.join(', ') + ': ' + e.message).slice(0, 500) }));
      throw e;
    }
  },
};
