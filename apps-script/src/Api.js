/**
 * Every call from the web page (google.script.run.api) and the Chrome extension (doPost) goes
 * through Api.dispatch, which checks the caller's role. Only top-level functions in Code.js are
 * reachable from the browser; everything here lives inside objects so it cannot be called directly.
 */
const Api = {
  // method -> required role: 'any' signed-in user, 'staff' (agents + admins) or 'admin'
  ACCESS: {
    me: 'any',
    bootstrap: 'any',
    listTickets: 'any',
    getTicket: 'any',
    createTicket: 'any',
    reply: 'any',
    getAttachment: 'any',
    getThumbnails: 'any',
    categories: 'any',
    updateTicket: 'staff',
    pushPassword: 'staff',
    entraPreview: 'staff',
    entraCreate: 'staff',
    entraProvision: 'staff',
    entraLookup: 'staff',
    entraMatches: 'staff',
    entraStatus: 'staff',
    googleProfile: 'staff',
    googleAddGroup: 'staff',
    googleRemoveGroup: 'staff',
    googleMoveOU: 'staff',
    entraReactivate: 'staff',
    entraSignOut: 'staff',
    accountSearch: 'staff',
    entraAppAccess: 'staff',
    entraSetAppAccess: 'staff',
    accountPerson: 'staff',
    entraLink: 'staff',
    entraUnlink: 'staff',
    entraResetPassword: 'staff',
    entraMethods: 'staff',
    entraResetMfa: 'staff',
    testEntra: 'admin',
    requestTypes: 'any',
    submitRequest: 'any',
    adminRequestTypes: 'admin',
    saveRequestType: 'admin',
    deleteRequestType: 'admin',
    moveRequestType: 'admin',
    addTask: 'staff',
    updateTask: 'staff',
    deleteTask: 'staff',
    logSos: 'staff',
    bulkUpdate: 'staff',
    mergeTicket: 'staff',
    dashboard: 'staff',
    canned: 'staff',
    saveCanned: 'staff',
    deleteCanned: 'staff',
    listUsers: 'staff',
    saveUser: 'admin',
    listTeams: 'staff',
    saveTeam: 'admin',
    deleteTeam: 'admin',
    saveCategory: 'admin',
    deleteCategory: 'admin',
    listRules: 'admin',
    saveRule: 'admin',
    deleteRule: 'admin',
    reorderRules: 'admin',
    testRules: 'admin',
    getSettings: 'admin',
    automationStatus: 'admin',
    adminAutomations: 'admin',
    saveAutomation: 'admin',
    deleteAutomation: 'admin',
    previewAutomation: 'admin',
    saveSettings: 'admin',
    mailLog: 'admin',
    activityLog: 'admin',
    checkMailNow: 'admin',
    systemStatus: 'owner',
    repairSetup: 'owner',
    setMailProcessing: 'owner',
    saveOwners: 'owner',
    grantAccess: 'owner',
    jiraStatus: 'owner',
    jiraConnect: 'owner',
    jiraStart: 'owner',
    jiraCancel: 'owner',
    jiraForget: 'owner',
  },
  WRITES: ['createTicket', 'reply', 'updateTicket', 'bulkUpdate', 'mergeTicket', 'saveCanned', 'deleteCanned', 'saveUser', 'saveTeam', 'deleteTeam', 'saveCategory', 'deleteCategory', 'saveRule', 'deleteRule', 'reorderRules', 'saveSettings', 'saveOwners', 'submitRequest', 'adminRequestTypes', 'saveRequestType', 'deleteRequestType', 'moveRequestType', 'addTask', 'updateTask', 'deleteTask', 'logSos', 'pushPassword', 'entraCreate', 'entraResetPassword', 'entraResetMfa', 'entraLink', 'entraUnlink', 'entraReactivate', 'entraSignOut', 'entraSetAppAccess', 'saveAutomation', 'deleteAutomation', 'googleAddGroup', 'googleRemoveGroup', 'googleMoveOU'],

  dispatch(method, args) {
    const need = Api.ACCESS[method];
    if (!need || typeof Api.methods[method] !== 'function') throw new Error('Unknown method ' + method);
    const run = () => {
      const user = Users.current();
      if (need === 'staff' && !Users.isStaff(user)) throw new Error('Only help desk agents can do that.');
      if (need === 'admin' && !Users.isAdmin(user)) throw new Error('Only help desk administrators can do that.');
      if (need === 'owner' && !Users.isOwner(user)) throw new Error('Only help desk owners can do that.');
      return Api.methods[method](user, args || {});
    };
    const result = Api.WRITES.indexOf(method) >= 0 ? Db.withLock(run) : run();
    return JSON.parse(JSON.stringify(result == null ? null : result));
  },

  /** Make sure a signed-in user has a row (first write they do). */
  persist(user) {
    if (user.via === 'link') {
      Users.findOrCreate(user.email, user.name);
      return user; // keep requester rights
    }
    return Users.get(user.email) || Users.findOrCreate(user.email, user.name);
  },

  lookups() {
    const map = (rows, key) => {
      const m = {};
      for (const r of rows) m[r[key || 'id']] = r;
      return m;
    };
    const tasks = {};
    for (const t of Db.table('Tasks').all()) {
      const s = tasks[t.ticketId] || (tasks[t.ticketId] = { total: 0, done: 0 });
      s.total++;
      if (t.done) s.done++;
    }
    return { teams: map(Db.table('Teams').all()), categories: map(Db.table('Categories').all()), users: map(Db.table('Users').all(), 'email'), types: map(Db.table('RequestTypes').all()), tasks };
  },

  view(t, lk) {
    lk = lk || Api.lookups();
    const u = lk.users[t.assigneeEmail];
    return {
      id: t.id,
      ref: Settings.ref(t.id),
      externalKey: t.externalKey || '',
      subject: t.subject,
      status: t.status,
      priority: t.priority,
      channel: t.channel,
      requesterEmail: t.requesterEmail,
      requesterName: t.requesterName,
      assigneeEmail: t.assigneeEmail,
      assigneeName: t.assigneeEmail ? (u ? u.name : t.assigneeEmail) : '',
      teamId: t.teamId,
      teamName: lk.teams[t.teamId] ? lk.teams[t.teamId].name : '',
      categoryId: t.categoryId,
      categoryName: lk.categories[t.categoryId] ? lk.categories[t.categoryId].name : '',
      tags: t.tags,
      watchers: t.watchers,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      firstResponseAt: t.firstResponseAt,
      firstResponseDue: t.firstResponseDue,
      resolutionDue: t.resolutionDue,
      resolvedAt: t.resolvedAt,
      closedAt: t.closedAt,
      overdue: Tickets.overdue(t),
      typeId: t.typeId || '',
      typeName: t.typeId && lk.types && lk.types[t.typeId] ? lk.types[t.typeId].name : '',
      tasksTotal: lk.tasks && lk.tasks[t.id] ? lk.tasks[t.id].total : 0,
      tasksDone: lk.tasks && lk.tasks[t.id] ? lk.tasks[t.id].done : 0,
      slaOverride: t.slaOverride,
      mergedInto: t.mergedInto,
      lastReplyBy: t.lastReplyBy,
      autoRules: t.autoRules,
      sourceUrl: t.sourceUrl,
    };
  },

  me(user) {
    const s = Settings.get();
    return {
      email: user.email,
      name: user.name,
      role: user.role,
      isAgent: Users.isStaff(user),
      isAdmin: Users.isAdmin(user),
      isOwner: Users.isOwner(user),
      helpdeskName: s.helpdeskName,
      appUrl: Settings.appUrl(),
    };
  },

  methods: {
    me(user) {
      return Api.me(user);
    },

    bootstrap(user) {
      const staff = Users.isStaff(user);
      return {
        me: Api.me(user),
        ticketPrefix: Settings.get().ticketPrefix,
        categories: Api.methods.categories(user),
        teams: staff ? Db.table('Teams').all().map((t) => ({ id: t.id, name: t.name })) : [],
        agents: staff ? Users.agents().map((u) => ({ email: u.email, name: u.name, available: u.available })) : [],
        canned: staff ? Api.methods.canned(user) : [],
        statuses: HD.STATUSES,
        priorities: HD.PRIORITIES,
        mailbox: Settings.mailbox(),
        defaultTeamId: staff ? Settings.get().defaultTeamId : '',
        requestTypes: Forms.available(user).map((t) => ({ id: t.id, name: t.name, description: t.description, icon: t.icon })),
        sos: staff && Settings.get().sosEnabled ? { url: Settings.get().sosUrl, message: Settings.get().sosMessage || HD.SOS_MESSAGE } : null,
        entra: staff ? { ready: Entra.config().ready, google: !!Entra.config().googleAppId, googleAdmin: typeof AdminDirectory !== 'undefined', apps: Entra.apps().map((x) => x.name) } : null,
        pwpush: staff ? (({ enabled, url, days, views }) => ({ enabled, url, days, views }))(PwPush.config()) : null,
      };
    },

    categories() {
      return Db.table('Categories')
        .all()
        .slice()
        .sort((a, b) => (a.position || 0) - (b.position || 0) || a.name.localeCompare(b.name))
        .map((c) => ({ id: c.id, name: c.name, position: c.position }));
    },

    /** args: {view, status, priority, teamId, assignee, categoryId, q, sort, dir, page, pageSize} */
    listTickets(user, a) {
      const staff = Users.isStaff(user);
      let view = a.view || (staff ? 'open' : 'requested');
      if (!staff && view !== 'requested') view = 'requested';
      const now = new Date().toISOString();
      const isOpen = (t) => HD.OPEN_STATUSES.indexOf(t.status) >= 0;
      const views = {
        requested: (t) => t.requesterEmail === user.email || (t.watchers || []).indexOf(user.email) >= 0,
        mine: (t) => t.assigneeEmail === user.email && isOpen(t),
        unassigned: (t) => !t.assigneeEmail && isOpen(t),
        open: isOpen,
        overdue: (t) => Tickets.overdue(t, now),
        awaiting: (t) => isOpen(t) && t.lastReplyBy === 'REQUESTER',
        resolved: (t) => t.status === 'RESOLVED' || t.status === 'CLOSED',
        all: () => true,
      };
      let rows = Db.table('Tickets').filter(views[view] || views.open);
      if (!staff) rows = rows.filter((t) => !t.mergedInto);
      if (a.status) rows = rows.filter((t) => t.status === a.status);
      if (a.priority) rows = rows.filter((t) => t.priority === a.priority);
      if (a.teamId) rows = rows.filter((t) => t.teamId === a.teamId);
      if (a.categoryId) rows = rows.filter((t) => t.categoryId === a.categoryId);
      if (a.assignee === 'none') rows = rows.filter((t) => !t.assigneeEmail);
      else if (a.assignee) rows = rows.filter((t) => t.assigneeEmail === a.assignee);
      if (a.tag) rows = rows.filter((t) => (t.tags || []).indexOf(a.tag) >= 0);
      if (a.q) {
        const q = String(a.q).trim().toLowerCase();
        const hitRef = Refs.resolve(q);
        const idq = hitRef ? hitRef.id : NaN;
        const msgHits = {};
        if (q.length >= 3) for (const m of Db.table('Messages').all()) if ((staff || !m.internal) && m.body.toLowerCase().indexOf(q) >= 0) msgHits[m.ticketId] = true;
        rows = rows.filter(
          (t) =>
            t.id === idq ||
            t.subject.toLowerCase().indexOf(q) >= 0 ||
            t.requesterEmail.indexOf(q) >= 0 ||
            t.requesterName.toLowerCase().indexOf(q) >= 0 ||
            (t.tags || []).some((g) => g.toLowerCase() === q) ||
            msgHits[t.id],
        );
      }
      const prio = { URGENT: 0, HIGH: 1, NORMAL: 2, LOW: 3 };
      const sort = a.sort || 'updatedAt';
      const dir = a.dir === 'asc' ? 1 : -1;
      rows.sort((x, y) => {
        let c;
        if (sort === 'priority') c = prio[y.priority] - prio[x.priority];
        else if (sort === 'id') c = x.id - y.id;
        else if (sort === 'due') c = String(x.resolutionDue || '9').localeCompare(String(y.resolutionDue || '9')) * -1;
        else c = String(x[sort] || '').localeCompare(String(y[sort] || ''));
        return c * dir || y.id - x.id;
      });
      const pageSize = Math.min(Math.max(Number(a.pageSize) || 25, 1), 100);
      const page = Math.max(Number(a.page) || 1, 1);
      const lk = Api.lookups();
      return { total: rows.length, page, pageSize, items: rows.slice((page - 1) * pageSize, page * pageSize).map((t) => Api.view(t, lk)) };
    },

    getTicket(user, a) {
      const t = Tickets.get(a.id);
      if (!Tickets.canView(user, t)) throw new Error('You do not have access to ticket ' + Settings.ref(a.id) + '.');
      const staff = Users.isStaff(user);
      const lk = Api.lookups();
      const messages = Tickets.messages(t.id)
        .filter((m) => staff || !m.internal)
        .map((m) => ({
          id: m.id,
          createdAt: m.createdAt,
          authorEmail: m.authorEmail,
          authorName: m.authorName,
          internal: m.internal,
          channel: m.channel,
          body: m.body,
          fromStaff: Users.isStaff(lk.users[m.authorEmail]),
          attachments: (m.attachments || []).map((x) => ({ fileId: x.fileId, name: x.name, mimeType: x.mimeType, size: x.size })),
        }));
      const events = staff
        ? Db.table('Events')
            .filter((e) => e.ticketId === t.id)
            .sort((x, y) => (x.at < y.at ? -1 : 1))
            .map((e) => ({
              at: e.at,
              actor: e.actor ? (lk.users[e.actor] ? lk.users[e.actor].name : e.actor) : 'System',
              type: e.type,
              data: e.data && e.data.ticketId ? Object.assign({}, e.data, { ticketRef: Refs.of(e.data.ticketId) }) : e.data,
            }))
        : [];
      // Request forms: the answers (labelled, in form order) and the task checklist.
      let request = null;
      if (t.typeId && t.answers) {
        const type = lk.types[t.typeId];
        const fields = type ? type.fields || [] : [];
        const rows = [];
        for (const f of fields) if (f.type !== 'heading' && f.type !== 'paragraph' && f.key in t.answers && !Logic.isEmpty(t.answers[f.key])) rows.push({ label: f.label, value: Forms.format(f, t.answers[f.key]) });
        for (const k of Object.keys(t.answers)) if (!fields.some((f) => f.key === k) && !Logic.isEmpty(t.answers[k])) rows.push({ label: k, value: Array.isArray(t.answers[k]) ? t.answers[k].join(', ') : String(t.answers[k]) });
        request = { typeName: type ? type.name : 'Request', icon: type ? type.icon : '📋', rows };
      }
      const tasks = staff ? Tasks.of(t.id).map(Tasks.view) : [];
      const taskSummary = Tasks.summary(t.id);
      const account = staff && Entra.config().ready ? { state: Entra.state(t.id), offer: Entra.offers(t) } : null;
      return { ticket: Object.assign(Api.view(t, lk), { mergedIntoRef: t.mergedInto ? Refs.of(t.mergedInto) : '' }), description: t.description, messages, events, request, tasks, taskSummary, account };
    },

    /** args: {subject, description, priority, categoryId, requesterEmail?, requesterName?, assigneeEmail?, teamId?, tags?, watchers?, sourceUrl?, screenshot?, files[], channel?} */
    createTicket(user, a) {
      user = Api.persist(user);
      const staff = Users.isStaff(user);
      const subject = String(a.subject || '').trim();
      const description = String(a.description || '').trim();
      if (!subject) throw new Error('Please enter a subject.');
      if (!description) throw new Error('Please describe the problem.');
      const files = (a.files || []).map(Files.fromUpload);
      if (a.screenshot) files.push(Files.fromUpload({ name: 'screenshot.jpg', data: a.screenshot }));
      let body = description;
      if (a.sourceUrl) body += '\n\nPage: ' + a.sourceUrl;
      const requester = staff && a.requesterEmail ? { email: a.requesterEmail, name: a.requesterName } : { email: user.email, name: user.name };
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requester.email)) throw new Error('Requester email is not valid.');
      const t = Tickets.create({
        subject,
        description: body,
        requester,
        channel: a.channel === 'EXTENSION' ? 'EXTENSION' : 'WEB',
        priority: HD.PRIORITIES.indexOf(a.priority) >= 0 ? a.priority : 'NORMAL',
        categoryId: a.categoryId || '',
        teamId: staff ? a.teamId || '' : '',
        assigneeEmail: staff ? a.assigneeEmail || '' : '',
        tags: staff ? Rules.parseList(a.tags) : [],
        watchers: Rules.parseList(a.watchers),
        sourceUrl: a.sourceUrl || '',
        files,
        actor: user.email,
      });
      return Api.view(t);
    },

    /** args: {ticketId, body, internal, status, files[]} */
    reply(user, a) {
      user = Api.persist(user);
      const t = Tickets.get(a.ticketId);
      if (!Tickets.canView(user, t)) throw new Error('You do not have access to this ticket.');
      if (!String(a.body || '').trim()) throw new Error('Please write a message.');
      const staff = Users.isStaff(user);
      if (!staff && t.status === 'CLOSED') throw new Error('This ticket is closed. Please open a new ticket.');
      Tickets.addMessage({
        ticketId: t.id,
        author: user,
        body: String(a.body).trim(),
        internal: staff && !!a.internal,
        status: staff && HD.STATUSES.indexOf(a.status) >= 0 ? a.status : undefined,
        channel: 'WEB',
        files: (a.files || []).map(Files.fromUpload),
      });
      return Api.methods.getTicket(user, { id: t.id });
    },

    updateTicket(user, a) {
      Tickets.update(Number(a.id), user, a.patch || {});
      return Api.methods.getTicket(user, { id: a.id });
    },

    bulkUpdate(user, a) {
      const ids = (a.ids || []).map(Number).slice(0, 200);
      for (const id of ids) Tickets.update(id, user, a.patch || {});
      return { updated: ids.length };
    },

    mergeTicket(user, a) {
      const into = typeof a.intoId === 'number' ? Tickets.get(a.intoId) : Refs.resolve(a.intoId);
      if (!into) throw new Error('No ticket ' + a.intoId + '.');
      const t = Tickets.merge(a.id, into.id, user);
      return Api.methods.getTicket(user, { id: t.id });
    },

    /** Small previews for a ticket's pictures: {fileId: data URL}. Drive makes the thumbnails. */
    getThumbnails(user, a) {
      const t = Tickets.get(a.ticketId);
      if (!Tickets.canView(user, t)) throw new Error('You do not have access to this ticket.');
      const staff = Users.isStaff(user);
      const visible = {};
      for (const m of Tickets.messages(t.id)) if (staff || !m.internal) for (const x of m.attachments || []) visible[x.fileId] = x;
      const out = {};
      for (const id of (a.fileIds || []).slice(0, 12)) {
        const meta = visible[id];
        if (!meta) continue;
        try {
          const file = DriveApp.getFileById(id);
          let blob = null;
          try {
            blob = file.getThumbnail(); // null until Drive has made one (new uploads)
          } catch (e) {
            blob = null;
          }
          if (!blob && meta.size && meta.size <= 1500000) blob = file.getBlob();
          if (blob) out[id] = 'data:' + (blob.getContentType() || meta.mimeType || 'image/png') + ';base64,' + Utilities.base64Encode(blob.getBytes());
        } catch (e) {
          // file gone or unreadable: no preview
        }
      }
      return out;
    },

    getAttachment(user, a) {
      const t = Tickets.get(a.ticketId);
      if (!Tickets.canView(user, t)) throw new Error('You do not have access to this ticket.');
      const staff = Users.isStaff(user);
      const found = Tickets.messages(t.id).some((m) => (staff || !m.internal) && (m.attachments || []).some((x) => x.fileId === a.fileId));
      if (!found) throw new Error('Attachment not found.');
      const blob = Files.blob(a.fileId);
      const meta = Tickets.messages(t.id)
        .map((m) => (m.attachments || []).find((x) => x.fileId === a.fileId))
        .filter(Boolean)[0];
      return { name: meta.name, mimeType: meta.mimeType, data: Utilities.base64Encode(blob.getBytes()) };
    },

    dashboard(user) {
      const all = Db.table('Tickets').all();
      const now = new Date();
      const iso = now.toISOString();
      const open = all.filter((t) => HD.OPEN_STATUSES.indexOf(t.status) >= 0);
      const byStatus = {};
      for (const s of HD.STATUSES) byStatus[s] = 0;
      for (const t of all) byStatus[t.status] = (byStatus[t.status] || 0) + 1;
      const days = [];
      const tz = Session.getScriptTimeZone();
      const key = (d) => Utilities.formatDate(new Date(d), tz, 'yyyy-MM-dd');
      for (let i = 13; i >= 0; i--) days.push({ day: key(now.getTime() - i * 86400000), created: 0, resolved: 0 });
      const idx = {};
      days.forEach((d, i) => (idx[d.day] = i));
      for (const t of all) {
        if (idx[key(t.createdAt)] != null) days[idx[key(t.createdAt)]].created++;
        if (t.resolvedAt && idx[key(t.resolvedAt)] != null) days[idx[key(t.resolvedAt)]].resolved++;
      }
      const lk = Api.lookups();
      const byTeam = {};
      for (const t of open) {
        const n = lk.teams[t.teamId] ? lk.teams[t.teamId].name : 'No team';
        byTeam[n] = (byTeam[n] || 0) + 1;
      }
      const byAgent = {};
      for (const t of open) if (t.assigneeEmail) byAgent[Users.displayName(t.assigneeEmail)] = (byAgent[Users.displayName(t.assigneeEmail)] || 0) + 1;
      const responded = all.filter((t) => t.firstResponseAt && t.createdAt > new Date(now.getTime() - 30 * 86400000).toISOString());
      const avgFirstResponseHours = responded.length
        ? responded.reduce((s, t) => s + (new Date(t.firstResponseAt) - new Date(t.createdAt)), 0) / responded.length / 3600000
        : null;
      return {
        open: open.length,
        unassigned: open.filter((t) => !t.assigneeEmail).length,
        mine: open.filter((t) => t.assigneeEmail === user.email).length,
        overdue: open.filter((t) => Tickets.overdue(t, iso)).length,
        awaiting: open.filter((t) => t.lastReplyBy === 'REQUESTER').length,
        byStatus,
        byTeam,
        byAgent,
        days,
        avgFirstResponseHours,
        recent: open
          .slice()
          .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
          .slice(0, 8)
          .map((t) => Api.view(t, lk)),
      };
    },

    canned() {
      return Db.table('Canned')
        .all()
        .slice()
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((c) => ({ id: c.id, title: c.title, body: c.body, createdBy: c.createdBy }));
    },

    saveCanned(user, a) {
      if (!String(a.title || '').trim() || !String(a.body || '').trim()) throw new Error('Title and text are required.');
      const data = { title: String(a.title).trim(), body: String(a.body) };
      if (a.id) {
        const c = Db.table('Canned').get(a.id);
        if (!c) throw new Error('Not found');
        if (!Users.isAdmin(user) && c.createdBy && c.createdBy !== user.email) throw new Error('Only the author or an admin can edit this response.');
        Db.table('Canned').update(a.id, data);
      } else Db.table('Canned').insert(Object.assign({ id: Db.newId(), createdBy: user.email }, data));
      return Api.methods.canned();
    },

    deleteCanned(user, a) {
      const c = Db.table('Canned').get(a.id);
      if (c && !Users.isAdmin(user) && c.createdBy !== user.email) throw new Error('Only the author or an admin can delete this response.');
      Db.table('Canned').remove(a.id);
      return Api.methods.canned();
    },

    listUsers() {
      const counts = {};
      for (const t of Db.table('Tickets').all()) if (t.assigneeEmail && HD.OPEN_STATUSES.indexOf(t.status) >= 0) counts[t.assigneeEmail] = (counts[t.assigneeEmail] || 0) + 1;
      const admins = Settings.get().bootstrapAdmins;
      return Db.table('Users')
        .all()
        .map((u) => ({
          email: u.email,
          name: u.name,
          role: admins.indexOf(u.email) >= 0 ? 'ADMIN' : u.role,
          bootstrap: admins.indexOf(u.email) >= 0,
          available: u.available,
          active: u.active,
          createdAt: u.createdAt,
          openTickets: counts[u.email] || 0,
        }))
        .sort((a, b) => HD.ROLES.indexOf(b.role) - HD.ROLES.indexOf(a.role) || a.name.localeCompare(b.name));
    },

    /** args: {email, name, role, available, active} — creates the user when new (e.g. adding an agent before first sign-in). */
    saveUser(user, a) {
      const email = Users.normalize(a.email);
      if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Error('Enter a valid email address.');
      if (a.role && HD.ROLES.indexOf(a.role) < 0) throw new Error('Invalid role');
      if (email === user.email && a.role && a.role !== 'ADMIN') throw new Error('You cannot remove your own admin role.');
      const existing = Users.findOrCreate(email, a.name);
      const patch = {};
      for (const k of ['name', 'role', 'available', 'active']) if (k in a) patch[k] = a[k];
      Db.table('Users').update(existing.email, patch);
      return Api.methods.listUsers();
    },

    listTeams() {
      return Db.table('Teams')
        .all()
        .map((t) => ({ id: t.id, name: t.name, strategy: t.strategy, members: t.members || [], notifyEmail: t.notifyEmail, lastAssigned: t.lastAssigned }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },

    saveTeam(user, a) {
      const name = String(a.name || '').trim();
      if (!name) throw new Error('Team name is required.');
      const members = Rules.parseList(a.members).map(Users.normalize);
      for (const m of members) {
        const u = Users.findOrCreate(m);
        if (!Users.isStaff(u)) Db.table('Users').update(m, { role: 'AGENT' });
      }
      const data = { name, strategy: HD.STRATEGIES.indexOf(a.strategy) >= 0 ? a.strategy : 'ROUND_ROBIN', members, notifyEmail: Users.normalize(a.notifyEmail) };
      if (a.id) Db.table('Teams').update(a.id, data);
      else Db.table('Teams').insert(Object.assign({ id: Db.newId(), lastAssigned: '' }, data));
      return Api.methods.listTeams();
    },

    deleteTeam(user, a) {
      Db.table('Teams').remove(a.id);
      return Api.methods.listTeams();
    },

    saveCategory(user, a) {
      const name = String(a.name || '').trim();
      if (!name) throw new Error('Category name is required.');
      if (a.id) Db.table('Categories').update(a.id, { name, position: Number(a.position) || 0 });
      else Db.table('Categories').insert({ id: Db.newId(), name, position: Number(a.position) || Db.table('Categories').all().length + 1 });
      return Api.methods.categories();
    },

    deleteCategory(user, a) {
      Db.table('Categories').remove(a.id);
      return Api.methods.categories();
    },

    listRules() {
      return Db.table('Rules')
        .all()
        .slice()
        .sort((a, b) => a.position - b.position)
        .map((r) => Object.assign({}, r));
    },

    saveRule(user, a) {
      const name = String(a.name || '').trim();
      if (!name) throw new Error('Rule name is required.');
      const keywords = Rules.parseList(a.keywords);
      const requesterEmails = Rules.parseList(a.requesterEmails).map(Users.normalize);
      for (const e of requesterEmails) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Not a valid email address: ' + e);
      if (!keywords.length && !requesterEmails.length) throw new Error('Add at least one keyword or requester.');
      const hoursOf = (v, what) => {
        if (v === '' || v == null) return '';
        const n = Rules.hours(v);
        if (n == null) throw new Error(what + ' must be a number of hours (0 or more), or blank.');
        return n;
      };
      for (const k of keywords.concat(Rules.parseList(a.excludeKeywords))) {
        if (/^\/.+\/$/.test(k) && !Rules.keywordToRegex(k, false)) throw new Error('Invalid regular expression: ' + k);
      }
      const data = {
        name,
        enabled: a.enabled !== false,
        matchField: ['SUBJECT', 'DESCRIPTION', 'BOTH'].indexOf(a.matchField) >= 0 ? a.matchField : 'BOTH',
        matchMode: a.matchMode === 'ALL' ? 'ALL' : 'ANY',
        keywords,
        excludeKeywords: Rules.parseList(a.excludeKeywords),
        wholeWord: a.wholeWord !== false,
        assignTeamId: a.assignTeamId || '',
        assignAgentEmail: Users.normalize(a.assignAgentEmail),
        setPriority: HD.PRIORITIES.indexOf(a.setPriority) >= 0 ? a.setPriority : '',
        setCategoryId: a.setCategoryId || '',
        addTags: Rules.parseList(a.addTags),
        stopProcessing: !!a.stopProcessing,
        requesterEmails,
        slaFirstResponseHours: hoursOf(a.slaFirstResponseHours, 'First response'),
        slaResolutionHours: hoursOf(a.slaResolutionHours, 'Resolution'),
      };
      if (a.id) Db.table('Rules').update(a.id, data);
      else {
        const max = Db.table('Rules').all().reduce((m, r) => Math.max(m, r.position || 0), 0);
        Db.table('Rules').insert(Object.assign({ id: Db.newId(), position: max + 1, hitCount: 0 }, data));
      }
      return Api.methods.listRules();
    },

    deleteRule(user, a) {
      Db.table('Rules').remove(a.id);
      return Api.methods.listRules();
    },

    reorderRules(user, a) {
      (a.ids || []).forEach((id, i) => {
        if (Db.table('Rules').get(id)) Db.table('Rules').update(id, { position: i + 1 });
      });
      return Api.methods.listRules();
    },

    /** Dry run: which rules match this text, and who would get the ticket? Nothing is saved. */
    testRules(user, a) {
      const rules = Db.table('Rules').filter((r) => r.enabled);
      const out = Rules.run(rules, a.subject || '', a.description || '', Users.normalize(a.requesterEmail));
      const lk = Api.lookups();
      const team = out.teamId || (!out.agentEmail ? Settings.get().defaultTeamId : '');
      return {
        matchedRules: out.matchedRules,
        teamName: team && lk.teams[team] ? lk.teams[team].name + (out.teamId ? '' : ' (default team)') : '',
        agent: out.agentEmail ? Users.displayName(out.agentEmail) : '',
        priority: out.priority || '',
        categoryName: out.categoryId && lk.categories[out.categoryId] ? lk.categories[out.categoryId].name : '',
        tags: out.tags,
        sla: out.sla || null,
      };
    },

    adminAutomations() {
      return { rules: Automations.list(), types: Db.table('RequestTypes').all().map((t) => ({ id: t.id, name: t.name })) };
    },
    saveAutomation(user, a) {
      return Automations.save(a);
    },
    deleteAutomation(user, a) {
      return Automations.remove(a.id);
    },
    previewAutomation(user, a) {
      return Automations.preview(a);
    },
    automationStatus() {
      return Maintenance.status();
    },
    getSettings() {
      const s = Settings.get();
      return Object.assign({}, s, {
        mailbox: Settings.mailbox(),
        scriptAccount: Settings.scriptAccount(),
        sendAsStatus: Outbound.sendAsStatus(),
        alwaysNotifyList: Notify.watchers(),
        pwpushTokenSet: PwPush.config().tokenSet,
        msSecretSet: Entra.config().secretSet,
        sosDefaultMessage: HD.SOS_MESSAGE,
        pendingDefaultMessage: Maintenance.PENDING_DEFAULT,
        deploymentUrl: ScriptApp.getService().getUrl() || '',
      });
    },

    /** Note on the ticket that SOS instructions were sent (the session itself runs in Splashtop). */
    logSos(user, a) {
      const t = Tickets.get(a.ticketId);
      Tickets.logEvent(t.id, user.email, 'remote_sos', {});
      return { ok: true };
    },

    requestTypes(user) {
      return Forms.available(user);
    },
    submitRequest(user, a) {
      user = Api.persist(user);
      Forms.migrate();
      return Api.view(Forms.submit(user, a));
    },
    adminRequestTypes() {
      Forms.seed();
      Forms.migrate();
      return Forms.all();
    },
    saveRequestType(user, a) {
      const t = Forms.save(a);
      return { saved: t, list: Forms.all() };
    },
    deleteRequestType(user, a) {
      Db.table('RequestTypes').remove(a.id);
      return Forms.all();
    },
    moveRequestType(user, a) {
      const list = Forms.all();
      const i = list.findIndex((t) => t.id === a.id);
      const j = i + (a.dir < 0 ? -1 : 1);
      if (i >= 0 && j >= 0 && j < list.length) {
        [list[i], list[j]] = [list[j], list[i]];
        list.forEach((t, k) => Db.table('RequestTypes').update(t.id, { position: k + 1 }));
      }
      return Forms.all();
    },
    addTask(user, a) {
      Tasks.add(user, a);
      return Api.methods.getTicket(user, { id: a.ticketId });
    },
    updateTask(user, a) {
      const task = Db.table('Tasks').get(a.id);
      Tasks.update(user, a);
      return Api.methods.getTicket(user, { id: task.ticketId });
    },
    deleteTask(user, a) {
      const task = Db.table('Tasks').get(a.id);
      Tasks.remove(user, a);
      return Api.methods.getTicket(user, { id: task ? task.ticketId : a.ticketId });
    },

    pushPassword(user, a) {
      return PwPush.push(user, a);
    },

    entraPreview(user, a) {
      return Entra.preview(user, a);
    },
    entraCreate(user, a) {
      return Entra.create(user, a);
    },
    /** Not under the write lock: it waits on Microsoft, and takes the lock itself only to record the result. */
    entraProvision(user, a) {
      return Entra.provision(user, a);
    },
    googleProfile(user, a) {
      return Workspace.profile(user, a);
    },
    googleAddGroup(user, a) {
      return Workspace.addGroup(user, a);
    },
    googleRemoveGroup(user, a) {
      return Workspace.removeGroup(user, a);
    },
    googleMoveOU(user, a) {
      return Workspace.moveOU(user, a);
    },
    entraStatus(user, a) {
      return Entra.status(user, a);
    },
    entraReactivate(user, a) {
      return Entra.reactivate(user, a);
    },
    entraSignOut(user, a) {
      return Entra.signOut(user, a);
    },
    entraAppAccess(user, a) {
      return Entra.appAccess(user, a);
    },
    entraSetAppAccess(user, a) {
      return Entra.setAppAccess(user, a);
    },
    accountSearch(user, a) {
      return Entra.search(user, a);
    },
    accountPerson(user, a) {
      return Entra.person(user, a);
    },
    entraMatches(user, a) {
      return Entra.matches(user, a);
    },
    entraLink(user, a) {
      return Entra.link(user, a);
    },
    entraUnlink(user, a) {
      return Entra.unlink(user, a);
    },
    entraLookup(user, a) {
      return Entra.lookup(user, a);
    },
    entraResetPassword(user, a) {
      return Entra.resetPassword(user, a);
    },
    entraMethods(user, a) {
      return Entra.methods(user, a);
    },
    entraResetMfa(user, a) {
      return Entra.resetMfa(user, a);
    },
    testEntra() {
      return Entra.test();
    },

    saveSettings(user, a) {
      a = Object.assign({}, a);
      if ('pwpushToken' in a) PwPush.setToken(a.pwpushToken); // kept in script properties, never in the sheet
      delete a.pwpushToken;
      if ('msClientSecret' in a) Entra.setSecret(a.msClientSecret); // script properties only
      delete a.msClientSecret;
      Entra.forget();
      delete a.bootstrapAdmins; // owners are managed on the System page, by owners only
      delete a.helpdeskAddress;
      Settings.save(a);
      return Api.methods.getSettings();
    },

    /** Everything the help desk records, newest first, across all tickets. args: {kind, actor, q, from, to, offset, limit} */
    activityLog(user, a) {
      const ACCOUNT = /^(ms_|google_|account_|password_link$|remote_sos$)/;
      const tickets = {};
      Db.table('Tickets').all().forEach((t) => (tickets[t.id] = t));
      const all = Db.table('Events').all();
      const actors = {};
      all.forEach((e) => (actors[e.actor || ''] = true));
      let ev = all;
      if (a.kind === 'accounts') ev = ev.filter((e) => ACCOUNT.test(e.type));
      else if (a.kind === 'tickets') ev = ev.filter((e) => !ACCOUNT.test(e.type));
      if (a.actor === '-') ev = ev.filter((e) => !e.actor);
      else if (a.actor) ev = ev.filter((e) => e.actor === a.actor);
      if (a.from) ev = ev.filter((e) => String(e.at).slice(0, 10) >= a.from);
      if (a.to) ev = ev.filter((e) => String(e.at).slice(0, 10) <= a.to);
      const q = String(a.q || '').trim().toLowerCase();
      if (q)
        ev = ev.filter((e) => {
          const t = tickets[e.ticketId];
          return (e.type + ' ' + e.actor + ' ' + JSON.stringify(e.data || {}) + ' ' + (t ? Settings.ref(t.id) + ' #' + t.id + ' ' + t.subject : '')).toLowerCase().indexOf(q) >= 0;
        });
      // newest first; events recorded in the same instant keep newest-first too (the sort is stable)
      ev = ev.slice().reverse().sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0));
      const offset = Math.max(0, Number(a.offset) || 0);
      const limit = Math.min(5000, Math.max(1, Number(a.limit) || 100));
      return {
        total: ev.length,
        actors: Object.keys(actors).filter(Boolean).sort().map((e) => ({ email: e, name: Users.displayName(e) })),
        items: ev.slice(offset, offset + limit).map((e) => {
          const t = tickets[e.ticketId];
          return { at: e.at, actor: e.actor || '', type: e.type, data: e.data || {}, ticketId: e.ticketId || null, ticketRef: t ? Settings.ref(t.id) : '', subject: t ? t.subject : '' };
        }),
      };
    },
    mailLog(user, a) {
      const rows = Db.table('MailLog')
        .all()
        .slice()
        .sort((x, y) => (x.at < y.at ? 1 : -1));
      const filtered = a.status ? rows.filter((r) => r.status === a.status) : rows;
      return filtered.slice(0, Math.min(Number(a.limit) || 100, 500)).map((r) => (r.ticketId ? Object.assign({}, r, { ticketRef: Refs.of(Number(r.ticketId)) }) : r));
    },

    checkMailNow() {
      return Inbound.run();
    },

    systemStatus() {
      const props = PropertiesService.getScriptProperties();
      const ssId = props.getProperty('SPREADSHEET_ID');
      const folderId = props.getProperty('ATTACHMENTS_FOLDER_ID');
      const triggers = ScriptApp.getProjectTriggers().map((t) => t.getHandlerFunction());
      const last = props.getProperty('lastInboxRun');
      return {
        owners: Settings.get().bootstrapAdmins,
        setupOwners: SETUP_OWNERS.map(Users.normalize),
        scriptAccount: Settings.scriptAccount(),
        mailbox: Settings.mailbox(),
        expectedAccount: props.getProperty('SCRIPT_ACCOUNT') || HELPDESK_ADDRESS,
        sendAsStatus: Outbound.sendAsStatus(),
        mailChecking: triggers.indexOf('processInbox') >= 0,
        maintenance: triggers.indexOf('hourlyMaintenance') >= 0,
        mailPaused: props.getProperty('mailPaused') === 'true',
        lastInboxRun: last ? JSON.parse(last) : null,
        spreadsheetUrl: ssId ? 'https://docs.google.com/spreadsheets/d/' + ssId + '/edit' : '',
        folderUrl: folderId ? 'https://drive.google.com/drive/folders/' + folderId : '',
        scriptUrl: 'https://script.google.com/home/projects/' + ScriptApp.getScriptId() + '/edit',
        deploymentUrl: ScriptApp.getService().getUrl() || '',
        ticketCount: Db.table('Tickets').all().length,
      };
    },

    repairSetup(user) {
      Setup.run();
      return Api.methods.systemStatus(user);
    },

    setMailProcessing(user, a) {
      Setup.setMailProcessing(!!a.on);
      return Api.methods.systemStatus(user);
    },

    /** args: {owners: 'a@x, b@y'} — the caller must stay an owner; SETUP_OWNERS can't be removed here. */
    saveOwners(user, a) {
      const list = Rules.parseList(a.owners).map(Users.normalize);
      for (const e of list) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Not a valid email address: ' + e);
      for (const e of SETUP_OWNERS.map(Users.normalize)) if (list.indexOf(e) < 0) list.push(e);
      if (list.indexOf(user.email) < 0) throw new Error('You cannot remove yourself as an owner. Ask another owner to do it.');
      Settings.save({ bootstrapAdmins: list });
      for (const e of list) Db.table('Users').update(Users.findOrCreate(e).email, { role: 'ADMIN', active: true });
      return Api.methods.systemStatus(user);
    },

    jiraStatus() {
      return Jira.status();
    },
    jiraConnect(user, a) {
      return Jira.connect(a);
    },
    jiraStart() {
      return Jira.start();
    },
    jiraCancel() {
      return Jira.cancel();
    },
    jiraForget() {
      return Jira.forget();
    },

    /** Give the signed-in owner edit access to the script project, the data sheet or the attachments folder. */
    grantAccess(user, a) {
      const props = PropertiesService.getScriptProperties();
      const ids = { script: ScriptApp.getScriptId(), data: props.getProperty('SPREADSHEET_ID'), attachments: props.getProperty('ATTACHMENTS_FOLDER_ID') };
      const id = ids[a.what];
      if (!id) throw new Error('Unknown item.');
      if (a.what === 'attachments') DriveApp.getFolderById(id).addEditor(user.email);
      else DriveApp.getFileById(id).addEditor(user.email);
      return { ok: true, what: a.what };
    },
  },
};
