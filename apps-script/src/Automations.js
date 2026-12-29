/**
 * Custom automations (Admin → Automations): time-based rules an admin builds.
 * WHEN a ticket matches the conditions AND it has been `wait` hours since its last activity (or since it was
 * created), DO the actions. Runs from the hourly job. A rule acts on a ticket at most once per quiet spell:
 * it runs again only after something else happens on the ticket. Rules timed from creation run once per ticket.
 */
const Automations = {
  ACTIONS: ['status', 'priority', 'assign', 'team', 'tags', 'reply', 'note', 'notify'],
  MAX_PER_RUN: 100,

  list() {
    return Db.table('Automations')
      .all()
      .slice()
      .sort((a, b) => (a.position || 0) - (b.position || 0));
  },

  /** Check and tidy a rule from the editor. Throws a readable error. */
  clean(a) {
    const name = String(a.name || '').trim().slice(0, 100);
    if (!name) throw new Error('Give the automation a name.');
    const c = a.conditions || {};
    const pick = (v, allowed, what) => {
      const list = [].concat(v || []).map(String).filter(Boolean);
      for (const x of list) if (allowed && allowed.indexOf(x) < 0) throw new Error('Unknown ' + what + ': ' + x);
      return list;
    };
    const conditions = {
      status: pick(c.status, HD.STATUSES, 'status'),
      priority: pick(c.priority, HD.PRIORITIES, 'priority'),
      categoryId: pick(c.categoryId),
      teamId: pick(c.teamId),
      typeId: pick(c.typeId),
      assigned: ['yes', 'no'].indexOf(c.assigned) >= 0 ? c.assigned : '',
      lastReplyBy: ['REQUESTER', 'AGENT'].indexOf(c.lastReplyBy) >= 0 ? c.lastReplyBy : '',
      tag: String(c.tag || '').trim().toLowerCase(),
    };
    const wait = Number(a.wait);
    if (!(wait >= 0 && wait <= 24 * 365)) throw new Error('The waiting time must be between 0 and 365 days.');
    const waitFrom = a.waitFrom === 'created' ? 'created' : 'activity';
    const actions = [].concat(a.actions || []).map((x) => ({ type: String(x.type || ''), value: x.value == null ? '' : String(x.value) }));
    if (!actions.length) throw new Error('Add at least one action.');
    for (const x of actions) {
      if (Automations.ACTIONS.indexOf(x.type) < 0) throw new Error('Unknown action: ' + x.type);
      if (x.type === 'status' && HD.STATUSES.indexOf(x.value) < 0) throw new Error('Choose a status to set.');
      if (x.type === 'priority' && HD.PRIORITIES.indexOf(x.value) < 0) throw new Error('Choose a priority to set.');
      if (x.type === 'assign' && x.value && !Users.isStaff(Users.get(x.value))) throw new Error('Tickets can only be assigned to agents: ' + x.value);
      if (x.type === 'team' && x.value && !Db.table('Teams').get(x.value)) throw new Error('Choose a team.');
      if (x.type === 'tags' && !Rules.parseList(x.value).length) throw new Error('Type the tags to add.');
      if (/^(reply|note|notify)$/.test(x.type) && !x.value.trim()) throw new Error('Write the message for “' + Automations.actionLabel(x.type) + '”.');
      if (x.value.length > 5000) throw new Error('Messages are limited to 5000 characters.');
    }
    return { name, enabled: a.enabled !== false, conditions, wait, waitFrom, actions };
  },

  actionLabel(type) {
    return { status: 'Set status', priority: 'Set priority', assign: 'Assign to', team: 'Move to team', tags: 'Add tags', reply: 'Reply to the requester', note: 'Add an internal note', notify: 'Email the assigned agent or team' }[type] || type;
  },

  /** Does the rule apply to this ticket now? */
  matches(rule, t, nowMs) {
    const c = rule.conditions || {};
    if (c.status && c.status.length ? c.status.indexOf(t.status) < 0 : t.status === 'CLOSED') return false;
    if (t.mergedInto) return false;
    if (c.priority && c.priority.length && c.priority.indexOf(t.priority) < 0) return false;
    if (c.categoryId && c.categoryId.length && c.categoryId.indexOf(String(t.categoryId || '')) < 0) return false;
    if (c.teamId && c.teamId.length && c.teamId.indexOf(String(t.teamId || '')) < 0) return false;
    if (c.typeId && c.typeId.length && c.typeId.indexOf(String(t.typeId || '')) < 0) return false;
    if (c.assigned === 'yes' && !t.assigneeEmail) return false;
    if (c.assigned === 'no' && t.assigneeEmail) return false;
    if (c.lastReplyBy && t.lastReplyBy !== c.lastReplyBy) return false;
    if (c.tag && (t.tags || []).map((x) => String(x).toLowerCase()).indexOf(c.tag) < 0) return false;
    const last = t.updatedAt || t.createdAt;
    const base = rule.waitFrom === 'created' ? t.createdAt : last;
    if (new Date(base).getTime() > nowMs - (Number(rule.wait) || 0) * 3600000) return false;
    const fired = (t.autoFired || {})[rule.id];
    if (fired && (rule.waitFrom === 'created' || fired >= last)) return false; // already done for this quiet spell
    return true;
  },

  fill(text, t) {
    return String(text || '')
      .replace(/\{name\}/g, Notify.firstName(t.requesterName || '') || 'there')
      .replace(/\{subject\}/g, t.subject)
      .replace(/\{ticket\}/g, Settings.ref(t.id))
      .replace(/\{assignee\}/g, t.assigneeEmail ? Users.displayName(t.assigneeEmail) : 'unassigned')
      .replace(/\{status\}/g, String(t.status || '').replace(/_/g, ' ').toLowerCase());
  },

  /** Do the rule's actions on one ticket. Returns what was done (for the ticket's history). */
  apply(rule, t) {
    const s = Settings.get();
    const system = { email: '' };
    const done = [];
    const patch = {};
    for (const x of rule.actions) {
      if (x.type === 'status' && t.status !== x.value) patch.status = x.value;
      if (x.type === 'priority' && t.priority !== x.value) patch.priority = x.value;
      if (x.type === 'assign' && (t.assigneeEmail || '') !== x.value) patch.assigneeEmail = x.value;
      if (x.type === 'team' && String(t.teamId || '') !== x.value) patch.teamId = x.value;
      if (x.type === 'tags') {
        const add = Rules.parseList(x.value);
        const tags = (patch.tags || t.tags || []).slice();
        add.forEach((g) => tags.indexOf(g) < 0 && tags.push(g));
        if (tags.length !== (t.tags || []).length) patch.tags = tags;
      }
    }
    if (Object.keys(patch).length) {
      t = Tickets.update(t.id, system, patch);
      Object.keys(patch).forEach((k) => done.push(k === 'assigneeEmail' ? 'assigned' : k));
    }
    for (const x of rule.actions) {
      if (x.type === 'reply' || x.type === 'note') {
        const now = Db.now();
        const from = x.type === 'reply' ? { email: Settings.mailbox(), name: s.helpdeskName } : { email: '', name: 'Automation: ' + rule.name };
        const msg = Db.table('Messages').insert({ id: Db.newId(), ticketId: t.id, createdAt: now, authorEmail: from.email, authorName: from.name, internal: x.type === 'note', channel: 'AUTO', body: Automations.fill(x.value, t), emailMessageId: '', attachments: [] });
        t = Db.table('Tickets').update(t.id, { updatedAt: now });
        if (x.type === 'reply') {
          const sent = Notify.safe(() => Notify.requesterReply(t, msg, from));
          if (sent) Db.table('Messages').update(msg.id, { emailMessageId: sent });
          done.push('replied to the requester');
        } else done.push('added a note');
      }
      if (x.type === 'notify') {
        const to = t.assigneeEmail ? [t.assigneeEmail] : Notify.teamRecipients(t);
        if (to.length) {
          const title = rule.name + ': ' + Settings.ref(t.id) + ' ' + t.subject;
          const m = Notify.staffLayout(title, t, 'Automation “' + rule.name + '” · Status: ' + String(t.status).replace('_', ' ').toLowerCase(), Automations.fill(x.value, t));
          Notify.safe(() => Notify.sendLogged(t, 'automation', to, { to, subject: '[Agent] ' + title + ' ' + Mail.ticketTag(t.id), text: m.text, html: m.html, replyTo: Settings.taggedMailbox(t.id), automated: true }));
          done.push('emailed ' + to.join(', '));
        }
      }
    }
    // remember it ran, as of now (after its own changes), so it waits for real activity before running again
    const fired = Object.assign({}, Tickets.get(t.id).autoFired || {});
    fired[rule.id] = Db.now();
    Db.table('Tickets').update(t.id, { autoFired: fired });
    Tickets.logEvent(t.id, '', 'automation', { name: rule.name, did: done });
    return done;
  },

  /** Hourly: run every enabled rule. */
  run(now) {
    const nowMs = (now || new Date()).getTime();
    let total = 0;
    for (const rule of Automations.list().filter((r) => r.enabled)) {
      let n = 0;
      let err = '';
      for (const t of Db.table('Tickets').all().slice()) {
        if (n >= Automations.MAX_PER_RUN) break;
        const fresh = Tickets.get(t.id);
        if (!Automations.matches(rule, fresh, nowMs)) continue;
        try {
          Automations.apply(rule, fresh);
          n++;
        } catch (e) {
          err = Settings.ref(t.id) + ': ' + e.message;
        }
      }
      if (n || err || rule.lastError) Db.table('Automations').update(rule.id, { runCount: (rule.runCount || 0) + n, lastRunAt: n ? Db.now() : rule.lastRunAt || '', lastError: err });
      total += n;
    }
    return total;
  },

  /** Which tickets would the rule act on at the next run? (changes nothing) */
  preview(a) {
    const rule = Object.assign({ id: a.id || '__preview__' }, Automations.clean(a));
    const nowMs = Date.now();
    const hits = Db.table('Tickets').filter((t) => Automations.matches(rule, t, nowMs));
    return { count: hits.length, capped: hits.length > Automations.MAX_PER_RUN, tickets: hits.slice(0, 25).map((t) => ({ id: t.id, ref: Settings.ref(t.id), subject: t.subject, status: t.status })) };
  },

  save(a) {
    const data = Automations.clean(a);
    if (a.id) {
      if (!Db.table('Automations').get(a.id)) throw new Error('That automation no longer exists.');
      return Db.table('Automations').update(a.id, data);
    }
    const max = Automations.list().reduce((m, r) => Math.max(m, r.position || 0), 0);
    return Db.table('Automations').insert(Object.assign({ id: Db.newId(), position: max + 1, runCount: 0, lastRunAt: '', lastError: '', createdAt: Db.now() }, data));
  },

  remove(id) {
    const sh = Db.table('Automations');
    if (!sh.get(id)) throw new Error('That automation no longer exists.');
    sh.remove(id);
    return { ok: true };
  },
};
