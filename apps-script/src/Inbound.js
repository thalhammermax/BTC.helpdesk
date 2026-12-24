/** Reads new mail in the help desk inbox and turns it into tickets or replies. */
const Inbound = {
  labelId(name) {
    const labels = Gmail.Users.Labels.list('me').labels || [];
    const found = labels.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (found) return found.id;
    return Gmail.Users.Labels.create({ name, labelListVisibility: 'labelShow', messageListVisibility: 'show' }, 'me').id;
  },

  searchName(label) {
    return label.toLowerCase().replace(/[\/\s]+/g, '-');
  },

  /**
   * Gmail search for unprocessed help desk mail. When the help desk address is the script account's
   * own address, that's simply its inbox. Otherwise the script account also receives other mail, so
   * only messages delivered or addressed to the help desk address are picked up (wherever a Gmail
   * filter filed them), starting from mailStartDate.
   */
  query(settings) {
    const done = '-label:' + Inbound.searchName(settings.processedLabel);
    const addr = Settings.mailbox();
    const since = settings.mailStartDate ? ' after:' + settings.mailStartDate : '';
    if (addr === Settings.scriptAccount()) return 'in:inbox ' + done + since;
    return '{deliveredto:' + addr + ' to:' + addr + ' cc:' + addr + '} ' + done + ' -in:sent -in:drafts -in:spam -in:trash' + since;
  },

  /**
   * Check the inbox. Safe to call often: a second run while one is in progress is skipped.
   * Each message is processed under the script lock on its own, so web users are never blocked for long.
   */
  run(opts) {
    opts = opts || {};
    const props = PropertiesService.getScriptProperties();
    const busyUntil = Number(props.getProperty('inboxRunUntil') || 0);
    if (busyUntil > Date.now()) return { skipped: 'another run is in progress' };
    props.setProperty('inboxRunUntil', String(Date.now() + 5.5 * 60 * 1000));
    const started = Date.now();
    const summary = { processed: 0, created: 0, appended: 0, skipped: 0, errors: 0 };
    try {
      Settings._cache = null;
      const settings = Settings.get();
      const processed = Inbound.labelId(settings.processedLabel);
      const failedName = settings.processedLabel.replace(/[^\/]+$/, 'Failed');
      const list = Gmail.Users.Messages.list('me', { q: Inbound.query(settings), maxResults: opts.max || 25 });
      const ids = (list.messages || []).map((m) => m.id).reverse(); // oldest first
      for (const id of ids) {
        if (Date.now() - started > 4.5 * 60 * 1000) break; // stay inside the 6 minute limit
        const result = Db.withLock(() => Inbound.processOne(id, processed, failedName, settings));
        if (!result) continue;
        summary.processed++;
        if (result.status === 'created') summary.created++;
        else if (result.status === 'appended') summary.appended++;
        else if (result.status === 'error') summary.errors++;
        else summary.skipped++;
      }
      props.setProperty('lastInboxRun', JSON.stringify({ at: new Date().toISOString(), summary }));
    } finally {
      props.deleteProperty('inboxRunUntil');
    }
    return summary;
  },

  /** Process and label one message. Runs under the script lock. Returns null if it was already handled. */
  processOne(id, processedLabelId, failedName, settings) {
    let result;
    let failed = false;
    try {
      if (Db.table('MailLog').filter((l) => l.gmailId === id).length) result = { status: 'duplicate' };
      else {
        const msg = Gmail.Users.Messages.get('me', id, { format: 'full' });
        if ((msg.labelIds || []).indexOf(processedLabelId) >= 0) return null;
        result = Inbound.processMessage(msg);
      }
    } catch (e) {
      failed = true;
      result = { status: 'error', reason: String(e && e.message ? e.message : e) };
      console.error('Inbound mail ' + id + ' failed: ' + (e && e.stack ? e.stack : e));
      Notify.safe(() => Db.table('MailLog').insert({ id: Db.newId(), at: Db.now(), gmailId: id, status: 'error', note: result.reason.slice(0, 500) }));
    }
    const add = [processedLabelId];
    if (failed) add.push(Inbound.labelId(failedName));
    const remove = ['UNREAD'];
    if (settings.archiveProcessedMail && !failed) remove.push('INBOX');
    Gmail.Users.Messages.modify({ addLabelIds: add, removeLabelIds: remove }, 'me', id);
    return result;
  },

  attachmentBlobs(msgId, parsed) {
    const blobs = [];
    for (const a of parsed.attachments) {
      if (a.inline && a.size < 15000) continue; // signature logos and similar
      if (a.size > HD.MAX_ATTACHMENT_BYTES) continue;
      const data = a.attachmentId ? Gmail.Users.Messages.Attachments.get('me', msgId, a.attachmentId).data : a.data;
      if (!data) continue;
      blobs.push(Utilities.newBlob(Mail.bytesOf(data), a.mimeType, a.filename));
    }
    return blobs;
  },

  /** Process one Gmail API message (format=full). */
  processMessage(msg) {
    const mail = Mail.parseGmailMessage(msg);
    const log = (status, ticketId, note) =>
      Db.table('MailLog').insert({
        id: Db.newId(),
        at: Db.now(),
        gmailId: msg.id,
        messageId: mail.messageId,
        from: mail.from ? mail.from.email : '',
        subject: mail.subject.slice(0, 300),
        status,
        ticketId: ticketId || '',
        note: note || '',
      });
    const settings = Settings.get();

    if (mail.messageId && Db.table('Messages').filter((m) => m.emailMessageId === mail.messageId).length) {
      log('duplicate');
      return { status: 'duplicate' };
    }
    if (!mail.from) {
      log('skipped', '', 'no sender');
      return { status: 'skipped', reason: 'no sender' };
    }
    const sender = mail.from.email;
    if (Settings.ownAddresses().indexOf(sender) >= 0) {
      log('skipped', '', 'sent by the help desk mailbox');
      return { status: 'skipped', reason: 'loop' };
    }
    if (Mail.isAutomated(mail.headers, mail.subject, sender)) {
      log('skipped', '', 'automated message');
      return { status: 'skipped', reason: 'automated' };
    }
    const domain = sender.split('@')[1];
    const existingUser = Users.get(sender);
    if (settings.allowedDomains.length && settings.allowedDomains.indexOf(domain) < 0 && !existingUser) {
      log('skipped', '', 'domain ' + domain + ' not allowed');
      return { status: 'skipped', reason: 'domain' };
    }

    // Is this a reply to an existing ticket? Message references first, then the subject tag, then the Gmail thread.
    let ticket = null;
    const refs = Mail.referencedIds(mail.inReplyTo, mail.references);
    if (refs.length) {
      const hit = Db.table('Messages').filter((m) => m.emailMessageId && refs.indexOf(m.emailMessageId) >= 0)[0];
      if (hit) ticket = Db.table('Tickets').get(hit.ticketId);
      if (!ticket) ticket = Db.table('Tickets').filter((t) => (t.refs || []).some((r) => refs.indexOf(r) >= 0))[0] || null;
    }
    if (!ticket) {
      const tagged = Mail.extractTicketId(mail.subject);
      if (tagged) ticket = Db.table('Tickets').get(tagged);
    }
    if (!ticket && msg.threadId) ticket = Db.table('Tickets').filter((t) => t.gmailThreadId === msg.threadId)[0] || null;
    for (let i = 0; ticket && ticket.mergedInto && i < 5; i++) ticket = Db.table('Tickets').get(ticket.mergedInto);

    const author = existingUser || Users.findOrCreate(sender, mail.from.name);
    const files = Inbound.attachmentBlobs(msg.id, mail);
    const fullText = String(mail.text || '').trim();

    if (ticket && ticket.status !== 'CLOSED') {
      const body = Mail.stripQuotedReply(fullText) || fullText || '(empty message)';
      Tickets.addMessage({ ticketId: ticket.id, author, body, channel: 'EMAIL', files, emailMessageId: mail.messageId });
      if (!Users.isStaff(author) && author.email !== ticket.requesterEmail && (ticket.watchers || []).indexOf(author.email) < 0) {
        Db.table('Tickets').update(ticket.id, { watchers: (Tickets.get(ticket.id).watchers || []).concat([author.email]) });
      }
      if (!ticket.gmailThreadId && msg.threadId) Db.table('Tickets').update(ticket.id, { gmailThreadId: msg.threadId });
      log('appended', ticket.id);
      return { status: 'appended', ticketId: ticket.id };
    }

    const own = Settings.ownAddresses();
    const cc = mail.to.concat(mail.cc).map((a) => a.email).filter((e) => own.indexOf(e) < 0 && e !== sender);
    const created = Tickets.create({
      subject: Mail.cleanSubject(mail.subject),
      description: ticket ? Mail.stripQuotedReply(fullText) || fullText : fullText || '(empty message)',
      requester: { email: sender, name: mail.from.name },
      channel: 'EMAIL',
      watchers: cc,
      files,
      emailMessageId: mail.messageId,
      gmailThreadId: ticket ? '' : msg.threadId,
      tags: ticket ? ['follow-up'] : [],
    });
    if (ticket) Tickets.logEvent(created.id, '', 'follow_up_of', { ticketId: ticket.id });
    log('created', created.id);
    return { status: 'created', ticketId: created.id };
  },
};
