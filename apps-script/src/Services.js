/** Users, attachments, assignment and ticket operations. */
const Users = {
  normalize(email) {
    return String(email || '').trim().toLowerCase();
  },

  /** The signed-in person (web app runs as the help desk account; this is the visitor). */
  current() {
    if (Users._link) return Users._link;
    const email = Users.normalize(Session.getActiveUser().getEmail());
    if (!email) throw new Error('Please sign in with your ' + Settings.get().orgDomain + ' Google account.');
    const u = Users.get(email);
    if (u && !u.active) throw new Error('Your help desk account is disabled.');
    return u || Users.virtual(email);
  },

  /** A user that has not been saved yet (avoids a sheet write on every page view). */
  virtual(email) {
    const admin = Settings.get().bootstrapAdmins.indexOf(email) >= 0;
    return { email, name: Users.nameFromEmail(email), role: admin ? 'ADMIN' : 'REQUESTER', available: true, active: true, createdAt: '' };
  },

  get(email) {
    const u = Db.table('Users').get(Users.normalize(email));
    if (u && Settings.get().bootstrapAdmins.indexOf(u.email) >= 0 && u.role !== 'ADMIN') u.role = 'ADMIN';
    return u;
  },

  nameFromEmail(email) {
    const local = String(email).split('@')[0].replace(/[._-]+/g, ' ');
    return local.replace(/\b\w/g, (c) => c.toUpperCase());
  },

  findOrCreate(email, name) {
    const e = Users.normalize(email);
    const existing = Users.get(e);
    if (existing) {
      if (name && existing.name === Users.nameFromEmail(e) && name !== existing.name) Db.table('Users').update(e, { name: String(name).trim() });
      return existing;
    }
    const v = Users.virtual(e);
    if (name) v.name = String(name).trim();
    v.createdAt = Db.now();
    return Db.table('Users').insert(v);
  },

  isStaff(u) {
    return !!u && (u.role === 'AGENT' || u.role === 'ADMIN');
  },

  isAdmin(u) {
    return !!u && u.role === 'ADMIN';
  },

  /** Owners are top-level admins (the bootstrapAdmins list, managed on the System page). */
  isOwner(u) {
    if (!u || u.via === 'link') return false;
    const e = Users.normalize(u.email);
    return Settings.get().bootstrapAdmins.indexOf(e) >= 0 || SETUP_OWNERS.map(Users.normalize).indexOf(e) >= 0;
  },

  agents() {
    const admins = Settings.get().bootstrapAdmins;
    return Db.table('Users')
      .filter((u) => u.active && (u.role === 'AGENT' || u.role === 'ADMIN' || admins.indexOf(u.email) >= 0))
      .sort((a, b) => a.name.localeCompare(b.name));
  },

  displayName(email) {
    if (!email) return '';
    const u = Db.table('Users').get(email);
    return u ? u.name : email;
  },
};

/**
 * Ticket numbers people see: PREFIX-YY-NNN, counting from 001 each year (by the ticket's created date).
 * The numeric `id` stays the internal key (URLs, links between rows) and never changes.
 */
const Refs = {
  of(id) {
    const t = typeof id === 'object' ? id : Db.table('Tickets').get(id);
    return t && t.ref ? t.ref : '#' + (t ? t.id : id);
  },

  yearOf(date) {
    return Utilities.formatDate(new Date(date || Date.now()), Session.getScriptTimeZone(), 'yy');
  },

  format(prefix, yy, seq) {
    return (prefix ? prefix + '-' : '') + yy + '-' + String(seq).padStart(3, '0');
  },

  /** "BTC-26-007" → {yy:'26', seq:7}; also "26-7" and "btc-26-7". */
  parse(text) {
    const m = /^(?:[A-Za-z][A-Za-z0-9]*-)?(\d{2})-(\d{1,6})$/.exec(String(text || '').trim());
    return m ? { yy: m[1], seq: Number(m[2]) } : null;
  },

  /** Next number for a ticket created at `date`. Call inside the script lock. */
  next(date) {
    const prefix = Settings.get().ticketPrefix;
    const yy = Refs.yearOf(date);
    const props = PropertiesService.getScriptProperties();
    let max = Number(props.getProperty('refFloor-' + yy) || 0); // numbers reserved by a running import
    for (const t of Db.table('Tickets').all()) {
      const p = Refs.parse(t.ref);
      if (p && p.yy === yy && p.seq > max) max = p.seq;
    }
    return Refs.format(prefix, yy, max + 1);
  },

  /** Find a ticket from what a person typed: "BTC-26-007", "26-7", an old Jira key "BTC-123", or "7" (this year). */
  resolve(text) {
    const s = String(text == null ? '' : text).trim().replace(/^#/, '');
    if (!s) return null;
    const rows = Db.table('Tickets').all();
    const p = Refs.parse(s);
    if (p) {
      const hit = rows.find((t) => {
        const q = Refs.parse(t.ref);
        return q && q.yy === p.yy && q.seq === p.seq;
      });
      if (hit) return hit;
    }
    const key = s.toUpperCase();
    const jira = rows.find((t) => t.externalKey && t.externalKey.toUpperCase() === key);
    if (jira) return jira;
    if (/^\d+$/.test(s)) {
      const yy = Refs.yearOf();
      return rows.find((t) => {
        const q = Refs.parse(t.ref);
        return q && q.yy === yy && q.seq === Number(s);
      }) || null;
    }
    return null;
  },

  /** Give numbers to tickets that don't have one yet, oldest first. Run from setup. */
  backfill() {
    const missing = Db.table('Tickets').filter((t) => !t.ref).sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id));
    for (const t of missing) Db.table('Tickets').update(t.id, { ref: Refs.next(t.createdAt) });
    return missing.length;
  },
};

const Files = {
  folder() {
    const id = PropertiesService.getScriptProperties().getProperty('ATTACHMENTS_FOLDER_ID');
    if (!id) throw new Error('Attachments folder missing. Run setup() again.');
    return DriveApp.getFolderById(id);
  },

  /** Save a blob for a ticket and return the attachment record kept on the message. */
  save(ticketId, blob) {
    const name = blob.getName() || 'attachment';
    const file = Files.folder().createFile(blob.setName(Settings.ref(ticketId) + ' ' + name));
    return { fileId: file.getId(), name, mimeType: blob.getContentType() || 'application/octet-stream', size: blob.getBytes().length };
  },

  blob(fileId) {
    return DriveApp.getFileById(fileId).getBlob();
  },

  /** Client uploads arrive as {name, mimeType, data(base64 or data: URL)}. */
  fromUpload(f) {
    let data = String(f.data || '');
    let mime = f.mimeType;
    const m = /^data:([^;,]+)?(;base64)?,(.*)$/.exec(data);
    if (m) {
      mime = mime || m[1];
      data = m[3];
    }
    const bytes = Utilities.base64Decode(data);
    if (bytes.length > HD.MAX_ATTACHMENT_BYTES) throw new Error(f.name + ' is larger than 20 MB.');
    return Utilities.newBlob(bytes, mime || 'application/octet-stream', String(f.name || 'upload').slice(0, 200));
  },
};

const Assignment = {
  openCount(email) {
    return Db.table('Tickets').filter((t) => t.assigneeEmail === email && HD.OPEN_STATUSES.indexOf(t.status) >= 0).length;
  },

  isAssignable(email) {
    const u = Users.get(email);
    return !!u && u.active && u.available && Users.isStaff(u);
  },

  /** Pick an available member of a team using the team's strategy and remember the choice. */
  pickTeamAgent(teamId) {
    const team = Db.table('Teams').get(teamId);
    if (!team) return undefined;
    const members = (team.members || [])
      .map(Users.normalize)
      .filter(Assignment.isAssignable)
      .sort();
    if (!members.length) return undefined;
    const email = Rules.pickAgent(
      team.strategy || 'NONE',
      members.map((m) => ({ email: m, openTickets: Assignment.openCount(m) })),
      team.lastAssigned,
    );
    if (email) Db.table('Teams').update(teamId, { lastAssigned: email });
    return email;
  },

  /** Evaluate rules against a new ticket and resolve team / agent. */
  decide(subject, description, requester) {
    const rules = Db.table('Rules').filter((r) => r.enabled);
    const out = Rules.run(rules, subject, description, requester);
    if (!out.teamId && !out.agentEmail && Settings.get().defaultTeamId) out.teamId = Settings.get().defaultTeamId;
    if (out.agentEmail) {
      if (Assignment.isAssignable(out.agentEmail)) out.assigneeEmail = Users.normalize(out.agentEmail);
      else if (!out.teamId) {
        const team = Db.table('Teams').filter((t) => (t.members || []).map(Users.normalize).indexOf(Users.normalize(out.agentEmail)) >= 0)[0];
        if (team) out.teamId = team.id;
      }
    }
    if (!out.assigneeEmail && out.teamId) out.assigneeEmail = Assignment.pickTeamAgent(out.teamId);
    for (const r of out.matchedRules) {
      const row = Db.table('Rules').get(r.id);
      if (row) Db.table('Rules').update(r.id, { hitCount: (row.hitCount || 0) + 1 });
    }
    return out;
  },
};

const Tickets = {
  logEvent(ticketId, actor, type, data) {
    Db.table('Events').insert({ id: Db.newId(), ticketId, at: Db.now(), actor: actor || '', type, data: data || {} });
  },

  nextId() {
    const props = PropertiesService.getScriptProperties();
    const max = Db.table('Tickets').all().reduce((m, t) => Math.max(m, t.id || 0), 0);
    const next = Math.max(Number(props.getProperty('nextTicketId') || 1), max + 1);
    props.setProperty('nextTicketId', String(next + 1));
    return next;
  },

  get(id) {
    const t = Db.table('Tickets').get(id);
    if (!t) throw new Error('Ticket ' + Settings.ref(id) + ' not found.');
    return t;
  },

  messages(ticketId) {
    return Db.table('Messages')
      .filter((m) => m.ticketId === Number(ticketId))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  },

  storeFiles(ticketId, files) {
    return (files || []).map((blob) => Files.save(ticketId, blob));
  },

  /**
   * input: {subject, description, html, requester{email,name}, channel, priority, categoryId, teamId,
   * assigneeEmail, tags, sourceUrl, watchers[], files[Blob], emailMessageId, gmailThreadId, actor}
   */
  create(input) {
    const settings = Settings.get();
    const requester = Users.findOrCreate(input.requester.email, input.requester.name);
    // Request forms decide routing themselves; keyword rules are for free-text problems.
    const explicit = !!(input.assigneeEmail || input.teamId || input.noKeywordRules);
    const decision = explicit ? null : Assignment.decide(input.subject, input.description, requester.email);
    const priority = input.forcePriority || (decision && decision.priority) || input.priority || 'NORMAL';
    const now = Db.now();
    // Custom SLAs for defined requesters apply even when an agent assigns the ticket by hand.
    const slaOverride = decision ? decision.sla || null : Rules.run(Db.table('Rules').filter((r) => r.enabled), input.subject, input.description, requester.email).sla || null;
    const due = Settings.slaDue(priority, now, slaOverride);
    const assignee = input.assigneeEmail || (decision && decision.assigneeEmail) || '';
    const tags = [];
    for (const t of (input.tags || []).concat(decision ? decision.tags : [])) if (t && tags.indexOf(t) < 0) tags.push(t);
    const watchers = [];
    for (const w of input.watchers || []) {
      const e = Users.normalize(w);
      if (e && e !== requester.email && Settings.ownAddresses().indexOf(e) < 0 && watchers.indexOf(e) < 0) watchers.push(e);
    }
    const id = Tickets.nextId();
    const ticket = Db.table('Tickets').insert({
      id,
      ref: Refs.next(),
      subject: String(input.subject || '(no subject)').slice(0, 500),
      description: input.description || '',
      status: assignee ? 'OPEN' : 'NEW',
      priority,
      channel: input.channel || 'WEB',
      requesterEmail: requester.email,
      requesterName: requester.name,
      assigneeEmail: assignee,
      teamId: input.teamId || (decision && decision.teamId) || '',
      categoryId: input.categoryId || (decision && decision.categoryId) || '',
      tags,
      watchers,
      createdAt: now,
      updatedAt: now,
      firstResponseDue: due.firstResponseDue,
      resolutionDue: due.resolutionDue,
      sourceUrl: input.sourceUrl || '',
      autoRules: decision ? decision.matchedRules.map((r) => r.name).join(', ') : '',
      gmailThreadId: input.gmailThreadId || '',
      refs: input.emailMessageId ? [input.emailMessageId] : [],
      lastReplyBy: 'REQUESTER',
      slaOverride,
      typeId: input.typeId || '',
      answers: input.answers || null,
    });
    Db.table('Messages').insert({
      id: Db.newId(),
      ticketId: id,
      createdAt: now,
      authorEmail: requester.email,
      authorName: requester.name,
      internal: false,
      channel: ticket.channel,
      body: input.description || '',
      emailMessageId: input.emailMessageId || '',
      attachments: Tickets.storeFiles(id, input.files),
    });
    for (const w of watchers) Users.findOrCreate(w);
    Tickets.logEvent(id, input.actor || requester.email, 'created', { channel: ticket.channel });
    if (decision && (decision.matchedRules.length || ticket.assigneeEmail || ticket.teamId))
      Tickets.logEvent(id, '', 'auto_assigned', { rules: decision.matchedRules, teamId: ticket.teamId, assignee: ticket.assigneeEmail });
    if (slaOverride) Tickets.logEvent(id, '', 'custom_sla', slaOverride);

    if (settings.sendAcknowledgement) Notify.safe(() => Notify.requesterCreated(ticket));
    // Don't email someone about a ticket they just assigned to themselves; otherwise everyone involved hears.
    const selfAssigned = input.actor && input.assigneeEmail && Users.normalize(input.assigneeEmail) === input.actor ? [input.actor] : [];
    const emailed = Notify.safe(() => Notify.agents(ticket, ticket.assigneeEmail ? 'assigned' : 'new', ticket.description, selfAssigned)) || [];
    if (settings.notifyAgentsOnNew) Notify.safe(() => Notify.newTicketWatchers(ticket, emailed, selfAssigned));
    return ticket;
  },

  /** input: {ticketId, author(user), body, internal, channel, files[Blob], emailMessageId, status} */
  addMessage(input) {
    let ticket = Tickets.get(input.ticketId);
    const settings = Settings.get();
    const author = input.author;
    const staff = Users.isStaff(author);
    const internal = staff && !!input.internal;
    const now = Db.now();
    const msg = Db.table('Messages').insert({
      id: Db.newId(),
      ticketId: ticket.id,
      createdAt: now,
      authorEmail: author.email,
      authorName: author.name,
      internal,
      channel: input.channel || 'WEB',
      body: input.body || '',
      emailMessageId: input.emailMessageId || '',
      attachments: Tickets.storeFiles(ticket.id, input.files),
    });
    const patch = { updatedAt: now };
    if (staff && !internal) {
      if (!ticket.firstResponseAt) patch.firstResponseAt = now;
      patch.status = input.status || (ticket.status === 'NEW' || ticket.status === 'OPEN' ? 'PENDING' : ticket.status);
      patch.lastReplyBy = 'AGENT';
    } else if (staff && internal && input.status) {
      patch.status = input.status;
    } else if (!staff) {
      patch.lastReplyBy = 'REQUESTER';
      if (ticket.status === 'PENDING' || ticket.status === 'ON_HOLD' || (ticket.status === 'RESOLVED' && settings.reopenOnReply)) patch.status = 'OPEN';
    }
    // An agent who comments on an unassigned ticket (reply or internal note) takes it.
    const claimed = staff && !ticket.assigneeEmail && settings.assignOnAgentComment !== false && Users.isStaff(Users.get(author.email));
    if (claimed) {
      patch.assigneeEmail = author.email;
      if (!patch.status && ticket.status === 'NEW') patch.status = 'OPEN';
    }
    if (patch.status === 'RESOLVED' && ticket.status !== 'RESOLVED') patch.resolvedAt = now;
    if (patch.status === 'CLOSED' && ticket.status !== 'CLOSED') patch.closedAt = now;
    if (patch.status === 'OPEN' && ticket.status === 'RESOLVED') patch.resolvedAt = '';
    if (input.emailMessageId) patch.refs = (ticket.refs || []).concat([input.emailMessageId]).slice(-20);
    const before = ticket.status;
    ticket = Db.table('Tickets').update(ticket.id, patch);
    if (patch.status && patch.status !== before) Tickets.logEvent(ticket.id, author.email, 'status', { from: before, to: patch.status });
    if (claimed) Tickets.logEvent(ticket.id, author.email, 'assignee', { from: '', to: author.email, reason: 'commented' });

    if (staff && !internal) {
      Notify.safe(() => {
        const sent = Notify.requesterReply(ticket, msg, author);
        if (sent) Db.table('Messages').update(msg.id, { emailMessageId: sent });
      });
    } else {
      Notify.safe(() => Notify.agents(ticket, internal ? 'note' : 'reply', input.body, author.email));
    }
    return msg;
  },

  /** patch: {subject, status, priority, assigneeEmail, teamId, categoryId, tags, watchers} */
  update(id, actor, patch) {
    const before = Object.assign({}, Tickets.get(id));
    const data = {};
    const allowed = ['subject', 'status', 'priority', 'assigneeEmail', 'teamId', 'categoryId', 'tags', 'watchers'];
    for (const k of allowed) if (k in patch) data[k] = patch[k];
    if (data.status && HD.STATUSES.indexOf(data.status) < 0) throw new Error('Invalid status');
    if (data.priority && HD.PRIORITIES.indexOf(data.priority) < 0) throw new Error('Invalid priority');
    if ('assigneeEmail' in data) {
      data.assigneeEmail = Users.normalize(data.assigneeEmail);
      if (data.assigneeEmail && !Users.isStaff(Users.get(data.assigneeEmail))) throw new Error('Tickets can only be assigned to agents.');
    }
    if (data.tags) data.tags = Rules.parseList(data.tags);
    if (data.watchers) data.watchers = Rules.parseList(data.watchers).map(Users.normalize).filter((e) => /@/.test(e) && e !== before.requesterEmail);
    const now = Db.now();
    if (data.status && data.status !== before.status) {
      if (data.status === 'RESOLVED') data.resolvedAt = now;
      if (data.status === 'CLOSED') data.closedAt = now;
      if (data.status !== 'RESOLVED' && data.status !== 'CLOSED') {
        data.resolvedAt = '';
        data.closedAt = '';
      }
    }
    if (data.priority && data.priority !== before.priority) {
      const due = Settings.slaDue(data.priority, before.createdAt, before.slaOverride);
      data.resolutionDue = due.resolutionDue;
      if (!before.firstResponseAt) data.firstResponseDue = due.firstResponseDue;
      data.slaNotified = false;
    }
    if (data.assigneeEmail && before.status === 'NEW' && !data.status) data.status = 'OPEN';
    data.updatedAt = now;
    const after = Db.table('Tickets').update(id, data);
    for (const w of data.watchers || []) Users.findOrCreate(w);

    const names = { assigneeEmail: 'assignee', teamId: 'team', categoryId: 'category' };
    for (const f of ['subject', 'status', 'priority', 'assigneeEmail', 'teamId', 'categoryId']) {
      if (f in data && String(before[f] || '') !== String(after[f] || '')) Tickets.logEvent(id, actor.email, names[f] || f, { from: before[f] || '', to: after[f] || '' });
    }
    if (data.tags && data.tags.join() !== (before.tags || []).join()) Tickets.logEvent(id, actor.email, 'tags', { from: before.tags, to: after.tags });
    if (data.watchers && data.watchers.join() !== (before.watchers || []).join()) Tickets.logEvent(id, actor.email, 'watchers', { to: after.watchers });

    if (after.assigneeEmail && after.assigneeEmail !== before.assigneeEmail && after.assigneeEmail !== actor.email)
      Notify.safe(() => Notify.agents(after, 'assigned', after.description, actor.email));
    if (after.status !== before.status && (after.status === 'RESOLVED' || (after.status === 'CLOSED' && before.status !== 'RESOLVED')))
      Notify.safe(() => Notify.requesterStatus(after, after.status));
    return after;
  },

  /** Move the conversation of `sourceId` into `targetId` and close the source. */
  merge(sourceId, targetId, actor) {
    sourceId = Number(sourceId);
    targetId = Number(targetId);
    if (sourceId === targetId) throw new Error('Pick a different ticket to merge into.');
    const source = Tickets.get(sourceId);
    const target = Tickets.get(targetId);
    if (target.mergedInto) throw new Error('Ticket ' + Settings.ref(targetId) + ' was itself merged into ' + Settings.ref(target.mergedInto) + '.');
    for (const m of Tickets.messages(sourceId)) {
      const prefix = m.internal ? '' : '[Merged from ' + Settings.ref(sourceId) + '] ';
      Db.table('Messages').update(m.id, { ticketId: targetId, body: prefix + m.body });
    }
    const watchers = (target.watchers || []).slice();
    for (const e of [source.requesterEmail].concat(source.watchers || [])) if (e !== target.requesterEmail && watchers.indexOf(e) < 0) watchers.push(e);
    Db.table('Tickets').update(targetId, {
      watchers,
      refs: (target.refs || []).concat(source.refs || []).slice(-30),
      updatedAt: Db.now(),
      tags: (target.tags || []).concat((source.tags || []).filter((t) => (target.tags || []).indexOf(t) < 0)),
    });
    Db.table('Tickets').update(sourceId, { status: 'CLOSED', closedAt: Db.now(), mergedInto: targetId, updatedAt: Db.now() });
    Tickets.logEvent(sourceId, actor.email, 'merged_into', { ticketId: targetId });
    Tickets.logEvent(targetId, actor.email, 'merged_from', { ticketId: sourceId });
    return Tickets.get(targetId);
  },

  canView(user, t) {
    return Users.isStaff(user) || t.requesterEmail === user.email || (t.watchers || []).indexOf(user.email) >= 0;
  },

  overdue(t, now) {
    if (HD.OPEN_STATUSES.indexOf(t.status) < 0) return false;
    now = now || new Date().toISOString();
    if (t.resolutionDue && t.resolutionDue < now) return true;
    return !!(!t.firstResponseAt && t.firstResponseDue && t.firstResponseDue < now);
  },
};
