/**
 * Google Workspace groups and organizational unit for one person, through the Admin SDK.
 * helpdesk@ needs its limited Google admin role. Guardrails: Google admins, Microsoft-protected accounts,
 * owners and listed accounts can't be changed; groups and OUs listed in Settings are off-limits.
 */
const Workspace = {
  ready() {
    if (!Entra.googleAdminAvailable()) throw new Error('helpdesk@ needs its Google admin role first (Settings → Microsoft accounts → Google admin role).');
  },

  lockedGroups() {
    return (Settings.get().gProtectedGroups || []).map((x) => String(x).toLowerCase());
  },
  lockedOUs() {
    return (Settings.get().gProtectedOUs || []).map((x) => String(x));
  },
  /** An OU is off-limits if it, or any OU above it, is listed. */
  ouLocked(path) {
    const p = String(path || '/');
    return Workspace.lockedOUs().some((x) => p === x || p.indexOf(x.replace(/\/$/, '') + '/') === 0);
  },

  /** The Google account, refusing admins and protected people. */
  target(email, what) {
    Workspace.ready();
    const e = String(email || '').trim().toLowerCase();
    const ga = Entra.googleAdminUser(e);
    if (!ga.available) throw new Error(ga.error);
    if (!ga.exists) throw new Error('No Google Workspace account found for ' + e + '.');
    if (what) {
      if (ga.isAdmin) throw new Error('The help desk won’t ' + what + ' for ' + ga.email + ': it’s a Google admin account. Do it in the Google Admin console.');
      const ms = Entra.config().ready ? Entra.findUser(ga.email) : null;
      if (ms) Entra.assertResettable(ms, what);
      else {
        const s = Settings.get();
        const listed = (s.bootstrapAdmins || []).concat(s.msProtected || []).map((x) => String(x).toLowerCase());
        if (listed.indexOf(ga.email) >= 0) throw new Error('The help desk won’t ' + what + ' for ' + ga.email + ': it’s a protected account.');
      }
    }
    return ga;
  },

  /** Everything the dialog shows: status, OU, groups, and what can be chosen. */
  profile(user, a) {
    const ga = Workspace.target(a.email);
    const u = AdminDirectory.Users.get(ga.email, { projection: 'basic', viewType: 'admin_view' });
    const lockedG = Workspace.lockedGroups();
    const groups = [];
    let token = '';
    for (let i = 0; i < 10; i++) {
      const r = AdminDirectory.Groups.list({ userKey: ga.email, maxResults: 200, pageToken: token || undefined });
      (r.groups || []).forEach((g) => groups.push({ email: String(g.email).toLowerCase(), name: g.name || g.email, locked: lockedG.indexOf(String(g.email).toLowerCase()) >= 0 }));
      token = r.nextPageToken;
      if (!token) break;
    }
    const all = [];
    token = '';
    for (let i = 0; i < 10; i++) {
      const r = AdminDirectory.Groups.list({ customer: 'my_customer', maxResults: 200, pageToken: token || undefined });
      (r.groups || []).forEach((g) => {
        const e = String(g.email).toLowerCase();
        if (lockedG.indexOf(e) < 0 && !groups.some((x) => x.email === e)) all.push({ email: e, name: g.name || g.email });
      });
      token = r.nextPageToken;
      if (!token) break;
    }
    const ous = [{ path: '/', name: '(top level)' }];
    const r = AdminDirectory.Orgunits.list('my_customer', { type: 'all' });
    (r.organizationUnits || []).forEach((o) => ous.push({ path: o.orgUnitPath, name: o.orgUnitPath }));
    ous.sort((x, y) => (x.path < y.path ? -1 : 1));
    const ou = u.orgUnitPath || '/';
    return {
      email: ga.email,
      name: ga.name,
      suspended: ga.suspended,
      isAdmin: ga.isAdmin,
      orgUnitPath: ou,
      ouLocked: Workspace.ouLocked(ou),
      orgUnits: ous.map((o) => ({ path: o.path, name: o.name, locked: Workspace.ouLocked(o.path) })),
      groups: groups.sort((x, y) => (x.name < y.name ? -1 : 1)),
      addable: all.sort((x, y) => (x.name < y.name ? -1 : 1)),
    };
  },

  addGroup(user, a) {
    const ga = Workspace.target(a.email, 'change Google groups');
    const g = String(a.group || '').trim().toLowerCase();
    if (!g) throw new Error('Choose a group.');
    if (Workspace.lockedGroups().indexOf(g) >= 0) throw new Error(g + ' is off-limits to the help desk (Settings).');
    try {
      AdminDirectory.Members.insert({ email: ga.email, role: 'MEMBER' }, g);
    } catch (e) {
      if (!/Member already exists|duplicate/i.test(String(e.message))) throw e;
    }
    Workspace.log(user, a, 'google_group_added', { email: ga.email, group: g });
    return Workspace.profile(user, a);
  },

  removeGroup(user, a) {
    const ga = Workspace.target(a.email, 'change Google groups');
    const g = String(a.group || '').trim().toLowerCase();
    if (Workspace.lockedGroups().indexOf(g) >= 0) throw new Error(g + ' is off-limits to the help desk (Settings).');
    try {
      AdminDirectory.Members.remove(g, ga.email);
    } catch (e) {
      if (!/not found|Resource Not Found/i.test(String(e.message))) throw e;
    }
    Workspace.log(user, a, 'google_group_removed', { email: ga.email, group: g });
    return Workspace.profile(user, a);
  },

  moveOU(user, a) {
    const ga = Workspace.target(a.email, 'move the Google account');
    const to = String(a.path || '').trim();
    if (!/^\//.test(to)) throw new Error('Choose an organizational unit.');
    const u = AdminDirectory.Users.get(ga.email, { projection: 'basic', viewType: 'admin_view' });
    const from = u.orgUnitPath || '/';
    if (Workspace.ouLocked(from)) throw new Error(ga.email + ' is in ' + from + ', which is off-limits to the help desk (Settings).');
    if (Workspace.ouLocked(to)) throw new Error(to + ' is off-limits to the help desk (Settings).');
    if (from !== to) AdminDirectory.Users.update({ orgUnitPath: to }, ga.email);
    Workspace.log(user, a, 'google_ou_moved', { email: ga.email, from, to });
    return Workspace.profile(user, a);
  },

  log(user, a, type, data) {
    Tickets.logEvent(a.ticketId ? Tickets.get(a.ticketId).id : null, user.email, type, data);
  },
};
