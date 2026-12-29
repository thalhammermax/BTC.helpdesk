/**
 * Microsoft Entra ID: agents create a new person's Microsoft account from an access-request ticket.
 * The account is added to the group that the Google Workspace provisioning app syncs, then pushed
 * to Google straight away with "provision on demand", so the Google account follows within a minute.
 *
 * Uses an app registration (client credentials) with these Microsoft Graph application permissions:
 *   User.ReadWrite.All, GroupMember.ReadWrite.All, Synchronization.ReadWrite.All,
 *   for password resets User-PasswordProfile.ReadWrite.All, for MFA resets UserAuthenticationMethod.ReadWrite.All
 * The client secret lives only in script properties. The temporary password goes to Password Pusher
 * (or is shown once to the agent) and is never saved in the help desk.
 */
const Entra = {
  SECRET_KEY: 'MS_CLIENT_SECRET',
  TOKEN_KEY: 'MS_TOKEN',
  SYNC_KEY: 'MS_SYNC_IDS',
  GRAPH: 'https://graph.microsoft.com/v1.0',

  config() {
    const s = Settings.get();
    const secretSet = !!PropertiesService.getScriptProperties().getProperty(Entra.SECRET_KEY);
    const c = {
      enabled: !!s.msEnabled,
      tenantId: s.msTenantId || '',
      clientId: s.msClientId || '',
      domain: s.msDomain || '',
      groupId: s.msGroupId || '',
      googleAppId: s.msGoogleAppId || '',
      secretSet,
    };
    c.ready = c.enabled && !!(c.tenantId && c.clientId && c.domain && secretSet);
    return c;
  },

  setSecret(secret) {
    const props = PropertiesService.getScriptProperties();
    if (secret === '') props.deleteProperty(Entra.SECRET_KEY);
    else if (secret) props.setProperty(Entra.SECRET_KEY, String(secret).trim());
    props.deleteProperty(Entra.TOKEN_KEY);
  },

  /** Forget the cached token and sync ids (after settings change). */
  forget() {
    const props = PropertiesService.getScriptProperties();
    props.deleteProperty(Entra.TOKEN_KEY);
    props.deleteProperty(Entra.SYNC_KEY);
    Object.keys(props.getProperties()).filter((k) => k.indexOf('MS_SYNC_APP_') === 0).forEach((k) => props.deleteProperty(k));
  },

  token() {
    const c = Entra.config();
    if (!c.ready) throw new Error('Microsoft account creation is not set up. An admin can set it up in Settings.');
    const props = PropertiesService.getScriptProperties();
    const cached = props.getProperty(Entra.TOKEN_KEY);
    if (cached) {
      const t = JSON.parse(cached);
      if (t.exp > Date.now() + 60000 && t.client === c.clientId) return t.token;
    }
    let res;
    try {
      res = UrlFetchApp.fetch('https://login.microsoftonline.com/' + encodeURIComponent(c.tenantId) + '/oauth2/v2.0/token', {
        method: 'post',
        payload: { client_id: c.clientId, client_secret: props.getProperty(Entra.SECRET_KEY), scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' },
        muteHttpExceptions: true,
      });
    } catch (e) {
      throw new Error('Could not reach Microsoft sign-in. Try again in a moment.');
    }
    let body = {};
    try {
      body = JSON.parse(res.getContentText());
    } catch (e) {
      body = {};
    }
    if (res.getResponseCode() !== 200 || !body.access_token) {
      const why = String(body.error_description || body.error || 'HTTP ' + res.getResponseCode()).split(/\r?\n/)[0];
      throw new Error('Microsoft rejected the help desk’s sign-in: ' + why.slice(0, 220) + ' Check the tenant ID, client ID and secret in Settings.');
    }
    props.setProperty(Entra.TOKEN_KEY, JSON.stringify({ token: body.access_token, exp: Date.now() + (Number(body.expires_in) || 3600) * 1000, client: c.clientId }));
    return body.access_token;
  },

  /** Call Microsoft Graph. Returns parsed JSON (or null for 204 / an allowed 404). Throws with Graph's message. */
  graph(method, path, body, opt) {
    opt = opt || {};
    const res = UrlFetchApp.fetch(/^https:/.test(path) ? path : Entra.GRAPH + path, {
      method,
      contentType: 'application/json',
      payload: body == null ? undefined : JSON.stringify(body),
      headers: Object.assign({ Authorization: 'Bearer ' + Entra.token(), Accept: 'application/json' }, opt.headers || {}),
      muteHttpExceptions: true,
    });
    const code = res.getResponseCode();
    const text = res.getContentText();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (e) {
      data = null;
    }
    if (code === 404 && opt.allow404) return null;
    if (code >= 200 && code < 300) return data;
    // A permission added in Entra only shows up in a new token: get one and try once more.
    if (code === 403 && !opt.retried && PropertiesService.getScriptProperties().getProperty(Entra.TOKEN_KEY)) {
      PropertiesService.getScriptProperties().deleteProperty(Entra.TOKEN_KEY);
      return Entra.graph(method, path, body, Object.assign({}, opt, { retried: true }));
    }
    const msg = (data && data.error && (data.error.message || data.error.code)) || 'HTTP ' + code;
    const err = new Error(code === 403 || /Authorization_RequestDenied|insufficient privileges/i.test(msg) ? 'Microsoft says the help desk app is missing a permission (' + msg + '). Check the API permissions and admin consent on the app registration.' : 'Microsoft: ' + msg);
    err.code = code;
    err.graph = msg;
    throw err;
  },

  /** The application permissions in the help desk's current Microsoft token (its "roles" claim). */
  grantedRoles() {
    try {
      let part = Entra.token().split('.')[1] || '';
      part += '='.repeat((4 - (part.length % 4)) % 4);
      const claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(part)).getDataAsString());
      return claims.roles || [];
    } catch (e) {
      return null;
    }
  },

  NEEDED: {
    create: ['User.ReadWrite.All', 'GroupMember.ReadWrite.All', 'Synchronization.ReadWrite.All'],
    password: ['User-PasswordProfile.ReadWrite.All', 'RoleManagement.Read.Directory'],
    mfa: ['UserAuthenticationMethod.ReadWrite.All', 'RoleManagement.Read.Directory'],
  },

  /** Global Administrator's fixed role template id (the same in every tenant). */
  GLOBAL_ADMIN: '62e90394-69f5-4237-9190-012177145e10',

  /**
   * Is this account off-limits to the help desk? Only Global Administrators are: whether the role is active,
   * PIM-eligible, or given through a role-assignable group. Microsoft does NOT stop an app with
   * User-PasswordProfile.ReadWrite.All from resetting admins, so the help desk checks before every change.
   * If the check can't be done, the account counts as protected. Returns {protected, reason}.
   */
  protection(u) {
    const fail = (what, e) => ({ protected: true, reason: 'couldn’t check ' + what + ' (' + (e.code === 403 ? 'the app needs RoleManagement.Read.Directory — add it as an Application permission and grant admin consent' : e.graph || e.message) + '), so changes are blocked to be safe' });
    const isGA = (x) => {
      const d = x.roleDefinition || {};
      return x.roleDefinitionId === Entra.GLOBAL_ADMIN || d.templateId === Entra.GLOBAL_ADMIN || d.id === Entra.GLOBAL_ADMIN || d.displayName === 'Global Administrator';
    };
    const exp = '&$expand=roleDefinition($select=id,templateId,displayName)';
    const active = (pid) => ((Entra.graph('get', '/roleManagement/directory/roleAssignments?$filter=' + encodeURIComponent("principalId eq '" + pid + "'") + exp) || {}).value || []).some(isGA);
    // tenants without PIM licensing just say so: nobody can be eligible there
    const eligible = (pid) => {
      try {
        return ((Entra.graph('get', '/roleManagement/directory/roleEligibilitySchedules?$filter=' + encodeURIComponent("principalId eq '" + pid + "'") + exp) || {}).value || []).some(isGA);
      } catch (e) {
        if (/licen[cs]e|P2|premium|AadPremiumLicenseRequired/i.test(e.graph || '')) return false;
        throw e;
      }
    };
    // 1. Global Administrator assigned to them
    try {
      if (active(u.id)) return { protected: true, reason: 'Global Administrator' };
    } catch (e) {
      return fail('admin roles', e);
    }
    // 2. Global Administrator they can activate (Privileged Identity Management)
    try {
      if (eligible(u.id)) return { protected: true, reason: 'eligible for Global Administrator' };
    } catch (e) {
      return fail('eligible admin roles', e);
    }
    // 3. Global Administrator given to a role-assignable group they're in
    try {
      let url = '/users/' + encodeURIComponent(u.id) + '/transitiveMemberOf/microsoft.graph.group?$select=id,displayName,isAssignableToRole&$top=999';
      for (let page = 0; url && page < 20; page++) {
        const r = Entra.graph('get', url) || {};
        for (const g of (r.value || []).filter((x) => x.isAssignableToRole)) {
          if (active(g.id) || eligible(g.id)) return { protected: true, reason: 'Global Administrator through the group “' + g.displayName + '”' };
        }
        url = r['@odata.nextLink'] || '';
      }
    } catch (e) {
      return fail('group memberships', e);
    }
    return { protected: false, reason: '' };
  },

  /** Throw unless the account may be reset from the help desk. */
  assertResettable(u, what) {
    const p = Entra.protection(u);
    if (p.protected) throw new Error('The help desk won’t ' + what + ' for ' + u.userPrincipalName + ': ' + p.reason + '. Protected accounts can only be changed in Entra by an administrator.');
  },

  /** A clear reason for a refusal: the permission isn't granted yet, or Microsoft is protecting the account. */
  denied(action, perm, e, upn) {
    const roles = Entra.grantedRoles();
    const has = (p) => roles && roles.indexOf(p) >= 0;
    if (roles && !has(perm))
      return new Error('The help desk app doesn’t have the ' + perm + ' permission yet, so it can’t ' + action + '. In Entra → App registrations → BTC Help Desk → API permissions, add it as an Application permission (not Delegated) and click “Grant admin consent”. It has: ' + (roles.join(', ') || 'no permissions') + '.');
    return new Error('Microsoft won’t let the help desk ' + action + ' for ' + (upn || 'this person') + ' (' + e.graph + '). The app has the permission, so this is almost certainly an admin account (e.g. Global Administrator) — Microsoft protects those. Do it in Entra, or try a regular staff account.');
  },

  /** "Mary Ann" → "maryann", "O'Brien" → "obrien", "José" → "jose". */
  namePart(s) {
    return String(s || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '')
      .replace(/^-+|-+$/g, '');
  },

  /** firstname.lastname, then firstname.lastname2, 3… for whatever is already taken (sign-in name or email). */
  freeAddress(first, last) {
    const c = Entra.config();
    const base = [Entra.namePart(first), Entra.namePart(last)].filter(Boolean).join('.');
    if (!base) throw new Error('Enter a first and last name.');
    const taken = Entra.takenLike(base);
    for (let n = 1; n < 100; n++) {
      const local = n === 1 ? base : base + n;
      const addr = (local + '@' + c.domain).toLowerCase();
      // also skip addresses an existing Google account uses, or provisioning would attach to that person
      if (taken.indexOf(addr) < 0 && !Entra.googleHas(addr)) return local;
    }
    throw new Error('Could not find a free address for ' + base + '.');
  },

  /** Every address in Entra that starts with this local part (sign-in names and email addresses). */
  takenLike(local) {
    const q = local.replace(/'/g, "''");
    const out = [];
    const add = (r) => ((r && r.value) || []).forEach((u) => [u.userPrincipalName, u.mail].concat(u.proxyAddresses || []).forEach((a) => a && out.push(String(a).replace(/^smtp:/i, '').toLowerCase())));
    add(Entra.graph('get', "/users?$select=userPrincipalName,mail,proxyAddresses&$top=999&$filter=startswith(userPrincipalName,'" + encodeURIComponent(q) + "')"));
    add(Entra.graph('get', "/users?$select=userPrincipalName,mail,proxyAddresses&$top=999&$filter=startswith(mail,'" + encodeURIComponent(q) + "')"));
    return out;
  },

  /** Pull likely values out of the form answers. Agents can change everything before creating. */
  suggest(ticket) {
    const a = ticket.answers || {};
    const type = ticket.typeId ? Db.table('RequestTypes').get(ticket.typeId) : null;
    const fields = (type && type.fields) || [];
    const find = (keys, labelRe) => {
      for (const k of keys) if (a[k] && typeof a[k] === 'string') return a[k].trim();
      const f = fields.find((x) => labelRe.test(x.label || '') && typeof a[x.key] === 'string' && a[x.key]);
      return f ? a[f.key].trim() : '';
    };
    const first = find(['first_name', 'firstname', 'given_name'], /first\s*name|given name/i);
    const last = find(['last_name', 'lastname', 'surname', 'family_name'], /last\s*name|surname|family name/i);
    return {
      givenName: first,
      surname: last,
      displayName: [first, last].filter(Boolean).join(' '),
      jobTitle: find(['job_title', 'title', 'position'], /job title|position/i),
      department: find(['department', 'dept'], /department/i),
      mobilePhone: find(['mobile_phone', 'mobile', 'cell_phone', 'phone'], /mobile|cell/i),
      personalEmail: find(['personal_email', 'email'], /personal email/i),
      employeeType: find(['role', 'employee_type', 'type'], /^role$|employee type/i),
    };
  },

  /** Does this ticket look like a new-account request (has a first and last name)? */
  offers(ticket) {
    if (!ticket.typeId || !ticket.answers) return false;
    const s = Entra.suggest(ticket);
    return !!(s.givenName && s.surname);
  },

  /** What the help desk has done in Microsoft for this ticket (from the activity history). */
  state(ticketId) {
    const ev = Db.table('Events')
      .filter((e) => e.ticketId === Number(ticketId) && /^ms_(account_created|account_linked|account_unlinked|google_provisioned)$/.test(e.type))
      .sort((x, y) => (x.at < y.at ? -1 : 1));
    const last = ev.filter((e) => e.type !== 'ms_google_provisioned').pop();
    if (!last || last.type === 'ms_account_unlinked') return null;
    const g = ev.filter((e) => e.type === 'ms_google_provisioned' && e.at >= last.at).pop();
    return {
      userId: last.data.userId,
      upn: last.data.upn,
      displayName: last.data.displayName,
      linked: last.type === 'ms_account_linked',
      createdAt: last.at,
      createdBy: last.actor ? Users.displayName(last.actor) : '',
      group: last.data.group || '',
      inGoogle: !!(last.data && last.data.inGoogle),
      google: g ? { ok: !!g.data.ok, message: g.data.message || '', at: g.at } : null,
    };
  },

  /**
   * Existing Entra accounts that might be this person, strongest first. Looks for the name in display names,
   * sign-in addresses starting firstname.lastname, the personal email on file, and (weaker) the same last name.
   */
  matches(user, a) {
    const t = Tickets.get(a.ticketId);
    Entra.token();
    const s = Entra.suggest(t);
    const sel = '$select=id,displayName,givenName,surname,userPrincipalName,mail,otherMails,jobTitle,department,accountEnabled,createdDateTime&$top=25';
    const q = (v) => String(v || '').replace(/'/g, "''").replace(/"/g, '');
    const found = {};
    const add = (list, reason, strong) =>
      (list || []).forEach((u) => {
        const m = (found[u.id] = found[u.id] || { user: u, reasons: [], strong: false });
        if (m.reasons.indexOf(reason) < 0) m.reasons.push(reason);
        if (strong) m.strong = true;
      });
    const get = (path, advanced) => {
      try {
        return (Entra.graph('get', '/users?' + sel + path, null, advanced ? { headers: { ConsistencyLevel: 'eventual' } } : {}) || {}).value || [];
      } catch (e) {
        if (e.code === 403) throw e;
        return [];
      }
    };
    const first = s.givenName.trim();
    const last = s.surname.trim();
    if (first && last) {
      add(get('&$search=' + encodeURIComponent('"displayName:' + q(first) + '" AND "displayName:' + q(last) + '"') + '&$count=true', true), 'name matches', true);
      const local = [Entra.namePart(first), Entra.namePart(last)].join('.');
      add(get('&$filter=' + encodeURIComponent("startswith(userPrincipalName,'" + q(local) + "')")), 'sign-in starts ' + local, true);
    }
    const pe = String(s.personalEmail || '').trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(pe)) add(get('&$filter=' + encodeURIComponent("otherMails/any(x:x eq '" + q(pe) + "')") + '&$count=true', true), 'has their personal email', true);
    if (last) add(get('&$filter=' + encodeURIComponent("surname eq '" + q(last) + "'")), 'same last name', false);
    const list = Object.keys(found)
      .map((id) => found[id])
      .sort((x, y) => (y.strong ? 1 : 0) - (x.strong ? 1 : 0) || y.reasons.length - x.reasons.length)
      .slice(0, 8)
      .map((m) => ({
        id: m.user.id,
        displayName: m.user.displayName || '',
        upn: m.user.userPrincipalName,
        jobTitle: m.user.jobTitle || '',
        department: m.user.department || '',
        enabled: m.user.accountEnabled !== false,
        created: m.user.createdDateTime || '',
        reasons: m.reasons,
        strong: m.strong,
      }));
    const c = Entra.config();
    // Google Workspace may know them even if Microsoft doesn't (accounts made in Google before Entra ran it).
    const gd = Entra.googleDirectory([first, last].filter(Boolean).join(' '), last, pe);
    const googleOnly = [];
    if (gd.people) {
      const inGoogle = {};
      gd.people.forEach((x) => (inGoogle[x.email] = x));
      list.forEach((x) => {
        const e = String(x.upn).toLowerCase();
        const ga = Entra.googleAdminUser(e);
        if (ga.available) {
          x.inGoogle = ga.exists;
          x.googleSuspended = ga.exists && ga.suspended;
        } else x.inGoogle = !!inGoogle[e];
      });
      const known = {};
      Object.keys(found).forEach((id) => {
        const u = found[id].user;
        [u.userPrincipalName, u.mail].filter(Boolean).forEach((e) => (known[String(e).toLowerCase()] = true));
      });
      for (const x of gd.people) {
        if (known[x.email]) continue;
        const nameHit = first && last && x.name.toLowerCase().indexOf(first.toLowerCase()) >= 0 && x.name.toLowerCase().indexOf(last.toLowerCase()) >= 0;
        const lastHit = last && x.name.toLowerCase().indexOf(last.toLowerCase()) >= 0;
        if (!nameHit && !lastHit && !x.viaEmail) continue;
        // a Google address might still be a Microsoft account under another name
        const ms = Entra.graph('get', '/users/' + encodeURIComponent(x.email) + '?$select=id,displayName,userPrincipalName', null, { allow404: true });
        if (ms) continue;
        const domain = x.email.split('@')[1];
        googleOnly.push({
          email: x.email,
          name: x.name,
          reasons: [nameHit ? 'name matches' : x.viaEmail ? 'has their personal email' : 'same last name'],
          strong: !!(nameHit || x.viaEmail),
          canCreate: domain === String(c.domain).toLowerCase(),
          local: x.email.split('@')[0],
          suspended: !!x.suspended,
        });
      }
      googleOnly.sort((a2, b2) => (b2.strong ? 1 : 0) - (a2.strong ? 1 : 0));
    }
    let group = '';
    if ((list.length || googleOnly.length) && c.groupId) {
      try {
        const g = Entra.graph('get', '/groups/' + encodeURIComponent(c.groupId) + '?$select=displayName', null, { allow404: true });
        group = g ? g.displayName : '';
      } catch (e) {
        group = '';
      }
    }
    return { name: [first, last].filter(Boolean).join(' '), candidates: list, googleOnly: googleOnly.slice(0, 6), googleError: gd.error || '', googleAdmin: Entra.googleAdminAvailable(), group, google: !!c.googleAppId };
  },

  /** The name on the Google Workspace account with this exact address, or '' (also '' when Google can't be searched). */
  googleHas(email) {
    const e = String(email || '').toLowerCase();
    const ga = Entra.googleAdminUser(e);
    if (ga.available) return ga.exists ? ga.name : '';
    const r = Entra.googleDirectory(e, '', '');
    const hit = (r.people || []).find((x) => x.email === e || (x.emails || []).indexOf(e) >= 0);
    return hit ? hit.name : '';
  },

  /**
   * People in this Google Workspace directory (the domain's profiles) matching a name or email.
   * Uses the People API as the help desk account, so it needs directory sharing on, not admin rights.
   */
  googleDirectory(fullName, lastName, personalEmail) {
    if (typeof People === 'undefined' || !People.People || !People.People.searchDirectoryPeople) return { people: null, error: '' };
    const out = {};
    let error = '';
    const search = (query, viaEmail) => {
      if (!query) return;
      try {
        const r = People.People.searchDirectoryPeople({ query, readMask: 'names,emailAddresses', sources: ['DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE'], pageSize: 25 });
        for (const p of (r && r.people) || []) {
          const emails = (p.emailAddresses || []).map((e) => String(e.value || '').toLowerCase()).filter(Boolean);
          const primary = (p.emailAddresses || []).find((e) => e.metadata && e.metadata.primary);
          const email = String((primary && primary.value) || emails[0] || '').toLowerCase();
          if (!email) continue;
          const name = ((p.names || [])[0] || {}).displayName || email;
          out[email] = out[email] || { email, name, emails, viaEmail: false };
          if (viaEmail) out[email].viaEmail = true;
        }
      } catch (e) {
        error = /sharing|PERMISSION_DENIED|403/i.test(String(e.message)) ? 'Google’s directory can’t be searched: turn on contact sharing in the Google Admin console (Directory → Directory settings → Sharing settings).' : 'Couldn’t search Google Workspace: ' + e.message;
      }
    };
    search(fullName, false);
    if (lastName && lastName !== fullName) search(lastName, false);
    if (personalEmail) search(personalEmail, true);
    if (lastName && Entra.googleAdminAvailable()) {
      try {
        const r = AdminDirectory.Users.list({ customer: 'my_customer', query: "familyName:'" + String(lastName).replace(/'/g, '') + "'", maxResults: 50, projection: 'basic', viewType: 'admin_view' });
        for (const u of (r && r.users) || []) {
          const email = String(u.primaryEmail || '').toLowerCase();
          if (!email) continue;
          out[email] = out[email] || { email, name: (u.name && u.name.fullName) || email, emails: [email].concat((u.aliases || []).map((x) => String(x).toLowerCase())), viaEmail: false };
          out[email].suspended = !!u.suspended;
        }
      } catch (e) {
        // People results are still used
      }
    }
    return { people: error && !Object.keys(out).length ? null : Object.keys(out).map((k) => out[k]), error };
  },

  /** True when helpdesk@ can use the Google Admin SDK (it has the limited admin role). Checked once per run. */
  googleAdminAvailable() {
    if (Entra._gaAvail != null) return Entra._gaAvail;
    if (typeof AdminDirectory === 'undefined' || !AdminDirectory.Users) return (Entra._gaAvail = false);
    try {
      AdminDirectory.Users.list({ customer: 'my_customer', maxResults: 1, projection: 'basic', viewType: 'admin_view' });
      Entra._gaAvail = true;
    } catch (e) {
      Entra._gaAvail = false;
    }
    return Entra._gaAvail;
  },

  /** A Google Workspace account's status via the Admin SDK. available:false when helpdesk@ has no admin role. */
  googleAdminUser(email) {
    if (!Entra.googleAdminAvailable()) return { available: false, error: 'helpdesk@ needs its Google admin role (see Settings → Microsoft accounts) to check or change Google suspensions.' };
    try {
      const u = AdminDirectory.Users.get(email, { projection: 'basic', viewType: 'admin_view' });
      return {
        available: true,
        exists: true,
        email: String(u.primaryEmail || email).toLowerCase(),
        name: (u.name && u.name.fullName) || u.primaryEmail,
        suspended: !!u.suspended,
        reason: u.suspensionReason || '',
        archived: !!u.archived,
        isAdmin: !!u.isAdmin, // super admin; delegated admins (custom roles) aren't protected
      };
    } catch (e) {
      if (/not found|Resource Not Found|404/i.test(String(e.message))) return { available: true, exists: false };
      return { available: false, error: 'Couldn’t read the Google account: ' + e.message };
    }
  },

  /** Current Microsoft and Google status of the account on this ticket (for the Accounts card). */
  status(user, a) {
    const st = Entra.state(a.ticketId);
    if (!st) return { microsoft: null, google: null };
    const u = Entra.findUser(st.upn);
    const ga = Entra.googleAdminUser(st.upn);
    return {
      microsoft: u ? { enabled: u.accountEnabled !== false } : { missing: true },
      google: ga.available ? (ga.exists ? { exists: true, suspended: ga.suspended, archived: ga.archived } : { exists: false }) : { unknown: true, error: ga.error },
    };
  },

  /**
   * Turn Microsoft sign-in back on and/or unsuspend the Google account. Same safeguard as resets:
   * admin, owner and protected accounts are refused, and the check fails closed.
   */
  reactivate(user, a) {
    const email = String(a.email || '').trim().toLowerCase();
    if (!email) throw new Error('Which account?');
    const ticket = a.ticketId ? Tickets.get(a.ticketId) : null;
    const done = { microsoft: false, google: false };
    const u = Entra.findUser(email);
    if (a.microsoft) {
      if (!u) throw new Error('No Microsoft account found for ' + email + '.');
      if (u.onPremisesSyncEnabled) throw new Error(u.userPrincipalName + ' is synced from on-premises Active Directory; enable it there.');
      Entra.assertResettable(u, 'turn sign-in back on');
      if (u.accountEnabled === false) {
        try {
          Entra.graph('patch', '/users/' + encodeURIComponent(u.id), { accountEnabled: true });
        } catch (e) {
          if (e.code === 403) throw Entra.denied('turn sign-in back on', 'User.ReadWrite.All', e, u.userPrincipalName);
          throw e;
        }
      }
      done.microsoft = true;
    }
    if (a.google) {
      const ga = Entra.googleAdminUser(email);
      if (!ga.available) throw new Error(ga.error);
      if (!ga.exists) throw new Error('No Google Workspace account found for ' + email + '.');
      if (ga.isAdmin) throw new Error('The help desk won’t unsuspend ' + ga.email + ': it’s a Google super admin account. Do it in the Google Admin console.');
      if (ga.archived) throw new Error(ga.email + ' is archived in Google, not suspended. Restore it in the Google Admin console (it needs a license).');
      // the Microsoft safeguard covers the same person when they have a Microsoft account; otherwise the owner/protected lists
      const ms = u || Entra.findUser(ga.email);
      if (ms) Entra.assertResettable(ms, 'unsuspend the Google account');
      if (ga.suspended) AdminDirectory.Users.update({ suspended: false }, ga.email);
      done.google = true;
    }
    if (!done.microsoft && !done.google) throw new Error('Nothing to reactivate.');
    Tickets.logEvent(ticket ? ticket.id : null, user.email, 'account_reactivated', { email, microsoft: done.microsoft, google: done.google });
    return done;
  },

  /**
   * Sign someone out everywhere: revoke their Microsoft sign-in sessions and/or reset their Google
   * sign-in cookies (Google signs them out on every device). a: {email, ticketId, microsoft, google}.
   * Every account is checked against the safeguard before anything is changed, and the check fails closed.
   */
  signOut(user, a) {
    const email = String(a.email || '').trim().toLowerCase();
    if (!email) throw new Error('Which account?');
    if (!a.microsoft && !a.google) throw new Error('Choose Microsoft, Google or both.');
    const ticket = a.ticketId ? Tickets.get(a.ticketId) : null;
    let u = null;
    let ga = null;
    if (a.microsoft) {
      if (!Entra.config().ready) throw new Error('Microsoft isn’t connected to the help desk.');
      u = Entra.findUser(email);
      if (!u) throw new Error('No Microsoft account found for ' + email + '.');
      Entra.assertResettable(u, 'sign out');
    }
    if (a.google) ga = Workspace.target(email, 'sign out');
    const out = { email, microsoft: false, google: false, errors: [] };
    if (u) {
      try {
        Entra.graph('post', '/users/' + encodeURIComponent(u.id) + '/revokeSignInSessions', {});
        out.microsoft = true;
      } catch (e) {
        out.errors.push(e.code === 403 ? Entra.denied('sign them out of Microsoft', 'User.RevokeSessions.All', e, u.userPrincipalName).message : 'Microsoft: ' + e.message);
      }
    }
    if (ga) {
      try {
        AdminDirectory.Users.signOut(ga.email);
        out.google = true;
      } catch (e) {
        const m = String((e && e.message) || e);
        out.errors.push(/scope/i.test(m)
          ? 'Google hasn’t approved the sign-out permission yet (' + m + '). Run authorizeGoogleSignOut once in the script editor as helpdesk@.'
          : /credentials|not authori[sz]ed|forbidden|insufficient|permission|denied/i.test(m)
            ? 'Google won’t let helpdesk@ sign ' + ga.email + ' out (' + m + '). ' + Workspace.signOutDiagnosis(ga.email)
            : 'Google: ' + m);
      }
    }
    if (!out.microsoft && !out.google) throw new Error(out.errors.join(' ') || 'Nothing was changed.');
    Tickets.logEvent(ticket ? ticket.id : null, user.email, 'account_signed_out', { email, microsoft: out.microsoft, google: out.google });
    return out;
  },

  /**
   * Accounts page search: by email or name, across Microsoft and Google. Returns one row per address with
   * what each side knows. a: {q}.
   */
  search(user, a) {
    const q = String(a.q || '').trim();
    if (q.length < 2) throw new Error('Type at least 2 letters of a name or an email address.');
    const people = {};
    const row = (email) => (people[email] = people[email] || { email, name: '', microsoft: null, google: null });
    const errors = [];
    const ms = Entra.config().ready;
    const isEmail = /^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(q);
    if (ms) {
      try {
        let list = [];
        if (isEmail) {
          const u = Entra.findUser(q);
          if (u) list = [u];
        } else {
          const words = q.replace(/["\\]/g, '').split(/\s+/).filter(Boolean).slice(0, 3);
          const search = words.map((w) => '"displayName:' + w + '"').join(' AND ');
          const r = Entra.graph('get', '/users?$select=id,displayName,userPrincipalName,accountEnabled,jobTitle&$top=25&$search=' + encodeURIComponent(search), null, { headers: { ConsistencyLevel: 'eventual' } });
          list = (r && r.value) || [];
        }
        list.forEach((u) => {
          const p = row(String(u.userPrincipalName).toLowerCase());
          p.name = p.name || u.displayName;
          p.microsoft = { upn: u.userPrincipalName, enabled: u.accountEnabled !== false, jobTitle: u.jobTitle || '' };
        });
      } catch (e) {
        errors.push('Microsoft: ' + e.message);
      }
    }
    if (Entra.googleAdminAvailable()) {
      try {
        const query = isEmail ? "email:'" + q.replace(/'/g, '') + "'" : q.replace(/['"]/g, '');
        const r = AdminDirectory.Users.list({ customer: 'my_customer', query, maxResults: 25, projection: 'basic', viewType: 'admin_view' });
        ((r && r.users) || []).forEach((g) => {
          const p = row(String(g.primaryEmail).toLowerCase());
          p.name = p.name || (g.name && g.name.fullName) || '';
          p.google = { suspended: !!g.suspended, archived: !!g.archived, isAdmin: !!g.isAdmin, orgUnitPath: g.orgUnitPath || '/' };
        });
      } catch (e) {
        errors.push('Google: ' + e.message);
      }
    }
    const items = Object.keys(people).map((k) => people[k]).sort((x, y) => String(x.name || x.email).localeCompare(String(y.name || y.email)));
    return { items, errors, microsoft: ms, google: Entra.googleAdminAvailable() };
  },

  /** Accounts page: one person — Microsoft and Google status, whether the help desk may change them, recent actions. */
  person(user, a) {
    const email = String(a.email || '').trim().toLowerCase();
    if (!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email)) throw new Error('Enter their email address.');
    const out = { email, name: '', microsoft: null, google: null, protected: false, protectedReason: '', history: [] };
    if (Entra.config().ready) {
      const u = Entra.findUser(email);
      if (u) {
        const p = Entra.protection(u);
        out.name = u.displayName;
        out.microsoft = { id: u.id, upn: u.userPrincipalName, enabled: u.accountEnabled !== false, jobTitle: u.jobTitle || '', synced: !!u.onPremisesSyncEnabled };
        if (p.protected) {
          out.protected = true;
          out.protectedReason = p.reason;
        }
      } else out.microsoft = { missing: true };
    }
    const ga = Entra.googleAdminUser(email);
    if (ga.available) {
      out.google = ga.exists ? { email: ga.email, suspended: !!ga.suspended, archived: !!ga.archived, isAdmin: !!ga.isAdmin } : { missing: true };
      if (ga.exists) {
        out.name = out.name || ga.name || '';
        if (ga.isAdmin && !out.protected) {
          out.protected = true;
          out.protectedReason = 'Google super admin';
        }
      }
    } else out.google = { unknown: true, error: ga.error };
    const keys = [email, out.microsoft && out.microsoft.upn, out.google && out.google.email].filter(Boolean).map((x) => String(x).toLowerCase());
    const tickets = {};
    Db.table('Tickets').all().forEach((t) => (tickets[t.id] = t));
    out.history = Db.table('Events')
      .all()
      .filter((e) => /^(ms_|google_|account_)/.test(e.type) && keys.some((k) => JSON.stringify(e.data || {}).toLowerCase().indexOf('"' + k + '"') >= 0))
      .reverse()
      .slice(0, 25)
      .map((e) => ({ at: e.at, actor: e.actor || '', actorName: e.actor ? Users.displayName(e.actor) : 'System', type: e.type, data: e.data || {}, ticketId: e.ticketId || null, ticketRef: tickets[e.ticketId] ? Settings.ref(e.ticketId) : '', subject: tickets[e.ticketId] ? tickets[e.ticketId].subject : '' }));
    return out;
  },

  /** "This is them": attach an existing account to the ticket, optionally adding it to the Google group. */
  link(user, a) {
    const t = Tickets.get(a.ticketId);
    const c = Entra.config();
    const u = Entra.graph('get', '/users/' + encodeURIComponent(a.userId) + '?$select=id,displayName,userPrincipalName', null, { allow404: true });
    if (!u) throw new Error('That account no longer exists in Entra.');
    let groupName = '';
    let groupError = '';
    // Already in Google Workspace → nothing to provision, so leave the provisioning group alone.
    const inGoogle = !!Entra.googleHas(u.userPrincipalName);
    if (a.addToGroup && c.groupId && !inGoogle) {
      try {
        Entra.graph('post', '/groups/' + encodeURIComponent(c.groupId) + '/members/$ref', { '@odata.id': 'https://graph.microsoft.com/v1.0/directoryObjects/' + u.id });
      } catch (e) {
        if (!/already exist/i.test(e.graph || '')) groupError = e.message;
      }
      if (!groupError) {
        const g = Entra.graph('get', '/groups/' + encodeURIComponent(c.groupId) + '?$select=displayName', null, { allow404: true });
        groupName = g ? g.displayName : c.groupId;
      }
    }
    Tickets.logEvent(t.id, user.email, 'ms_account_linked', { userId: u.id, upn: u.userPrincipalName, displayName: u.displayName, group: groupName, groupError, inGoogle });
    return { state: Entra.state(t.id), groupError };
  },

  /** Undo a link made by mistake (created accounts stay). */
  unlink(user, a) {
    const t = Tickets.get(a.ticketId);
    const st = Entra.state(t.id);
    if (!st || !st.linked) throw new Error('Only a linked existing account can be unlinked.');
    Tickets.logEvent(t.id, user.email, 'ms_account_unlinked', { upn: st.upn });
    return { state: null };
  },

  /** For the create dialog: suggested values and a free address. */
  preview(user, a) {
    const t = Tickets.get(a.ticketId);
    const c = Entra.config();
    Entra.token(); // fails clearly if it isn't set up
    const s = Entra.suggest(t);
    let local = '';
    let note = '';
    try {
      local = s.givenName && s.surname ? Entra.freeAddress(s.givenName, s.surname) : '';
    } catch (e) {
      note = e.message;
    }
    let group = '';
    if (c.groupId) {
      const g = Entra.graph('get', '/groups/' + encodeURIComponent(c.groupId) + '?$select=displayName', null, { allow404: true });
      group = g ? g.displayName : '(group not found — check Settings)';
    }
    return Object.assign(s, { local, domain: c.domain, group, google: !!c.googleAppId, note, existing: Entra.state(t.id) });
  },

  randomPassword() {
    const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%*?-'];
    const all = sets.join('');
    const bytes = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
    const pick = (set, i) => set[parseInt(bytes.substr(i * 2, 2), 16) % set.length];
    const chars = sets.map((set, i) => pick(set, i));
    for (let i = 4; i < 16; i++) chars.push(pick(all, i));
    // shuffle so the character classes aren't always in the same places
    for (let i = chars.length - 1; i > 0; i--) {
      const j = parseInt(bytes.substr(32 + (i % 16) * 2, 2), 16) % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  },

  /**
   * Create the Microsoft account. a: {ticketId, givenName, surname, displayName, local, jobTitle, department,
   * mobilePhone, personalEmail, employeeType, passwordLink}. Returns {upn, userId, link?, password?, group}.
   */
  create(user, a) {
    const t = Tickets.get(a.ticketId);
    const c = Entra.config();
    if (Entra.state(t.id) && !a.again) throw new Error('A Microsoft account was already created on this ticket.');
    const givenName = String(a.givenName || '').trim();
    const surname = String(a.surname || '').trim();
    if (!givenName || !surname) throw new Error('Enter a first and last name.');
    const displayName = String(a.displayName || '').trim() || givenName + ' ' + surname;
    let local = String(a.local || '').trim().toLowerCase();
    if (!local) local = Entra.freeAddress(givenName, surname);
    if (!/^[a-z0-9][a-z0-9._-]{0,62}[a-z0-9]$/.test(local) || /\.\./.test(local)) throw new Error('The sign-in name can use letters, numbers, dots, - and _ (e.g. ' + Entra.namePart(givenName) + '.' + Entra.namePart(surname) + ').');
    // If the name was taken since the dialog opened, add the next number after the last name.
    const taken = Entra.takenLike(local.replace(/\d+$/, ''));
    if (taken.indexOf((local + '@' + c.domain).toLowerCase()) >= 0) {
      const base = local.replace(/\d+$/, '');
      for (let n = 2; n < 100 && taken.indexOf((local + '@' + c.domain).toLowerCase()) >= 0; n++) local = base + n;
    }
    // An address already used in Google Workspace is only allowed when the agent chose to attach to that account.
    const gName = Entra.googleHas(local + '@' + c.domain);
    const attaching = gName && String(a.attachGoogle || '').toLowerCase() === (local + '@' + c.domain).toLowerCase();
    if (gName && String(a.attachGoogle || '').toLowerCase() !== (local + '@' + c.domain).toLowerCase())
      throw new Error(local + '@' + c.domain + ' is already a Google Workspace account (' + gName + '). If that’s this person, use “Create Microsoft account for this address” on their Google match; otherwise choose another sign-in name.');
    const password = Entra.randomPassword();
    const body = {
      accountEnabled: true,
      displayName,
      givenName,
      surname,
      mailNickname: local.replace(/[^a-z0-9._-]/g, ''),
      userPrincipalName: local + '@' + c.domain,
      passwordProfile: { forceChangePasswordNextSignIn: true, password },
    };
    const opt = (k, v, max) => {
      v = String(v || '').trim();
      if (v) body[k] = v.slice(0, max || 64);
    };
    opt('jobTitle', a.jobTitle, 128);
    opt('department', a.department, 64);
    opt('mobilePhone', a.mobilePhone, 64);
    opt('employeeType', a.employeeType, 64);
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(a.personalEmail || '').trim())) body.otherMails = [String(a.personalEmail).trim()];
    let created = null;
    for (let tries = 0; tries < 5 && !created; tries++) {
      try {
        created = Entra.graph('post', '/users', body);
      } catch (e) {
        // A recently deleted account can still hold the name: move on to the next number.
        if (/already exists|ObjectConflict/i.test(e.graph || '')) {
          const base = local.replace(/\d+$/, '');
          const n = Number((local.match(/(\d+)$/) || [0, 1])[1]) + 1;
          local = base + n;
          body.userPrincipalName = local + '@' + c.domain;
          body.mailNickname = local;
          continue;
        }
        throw e;
      }
    }
    if (!created) throw new Error('Could not find a free sign-in name. Try a different one.');
    // Into the group the Google Workspace provisioning app syncs.
    let groupName = '';
    let groupError = '';
    if (c.groupId) {
      try {
        Entra.graph('post', '/groups/' + encodeURIComponent(c.groupId) + '/members/$ref', { '@odata.id': 'https://graph.microsoft.com/v1.0/directoryObjects/' + created.id });
        const g = Entra.graph('get', '/groups/' + encodeURIComponent(c.groupId) + '?$select=displayName', null, { allow404: true });
        groupName = g ? g.displayName : c.groupId;
      } catch (e) {
        groupError = e.message;
      }
    }
    Tickets.logEvent(t.id, user.email, 'ms_account_created', { userId: created.id, upn: body.userPrincipalName, displayName, group: groupName, groupError });
    const out = { upn: body.userPrincipalName, userId: created.id, displayName, group: groupName, groupError, personalEmail: body.otherMails ? body.otherMails[0] : '' };
    // The password goes to Password Pusher, or back to the agent once. It is never saved.
    if (a.passwordLink !== false && PwPush.config().enabled) {
      try {
        out.link = PwPush.push(user, { payload: password, ticketId: t.id }).url;
      } catch (e) {
        out.password = password;
        out.linkError = e.message;
      }
    } else out.password = password;
    if (attaching && a.unsuspendGoogle) {
      try {
        Entra.reactivate(user, { email: body.userPrincipalName, google: true, ticketId: t.id });
        out.googleUnsuspended = true;
      } catch (e) {
        out.googleUnsuspendError = e.message;
      }
    }
    return out;
  },

  /** Find a user by sign-in address or email alias. Returns null if there's no such account. */
  findUser(email) {
    email = String(email || '').trim().toLowerCase();
    if (!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email)) throw new Error('Enter their email address.');
    const sel = '$select=id,displayName,userPrincipalName,mail,otherMails,accountEnabled,jobTitle,onPremisesSyncEnabled';
    let u = Entra.graph('get', '/users/' + encodeURIComponent(email) + '?' + sel, null, { allow404: true });
    if (!u) {
      const r = Entra.graph('get', '/users?' + sel + "&$filter=" + encodeURIComponent("mail eq '" + email + "' or proxyAddresses/any(x:x eq 'smtp:" + email + "')"), null, { headers: { ConsistencyLevel: 'eventual' } });
      u = r && r.value && r.value[0];
    }
    return u || null;
  },

  /** For the reset dialog: who is this? */
  lookup(user, a) {
    const u = Entra.findUser(a.email);
    if (!u) return { found: false };
    const p = Entra.protection(u);
    return { found: true, displayName: u.displayName, upn: u.userPrincipalName, jobTitle: u.jobTitle || '', enabled: u.accountEnabled !== false, synced: !!u.onPremisesSyncEnabled, protected: p.protected, protectedReason: p.reason };
  },

  /**
   * Set a new temporary password. a: {email, ticketId, forceChange, signOut, passwordLink}.
   * Microsoft refuses for admin accounts unless the app holds a higher admin role (by design).
   */
  resetPassword(user, a) {
    const u = Entra.findUser(a.email);
    if (!u) throw new Error('No Microsoft account found for ' + a.email + '.');
    if (u.onPremisesSyncEnabled) throw new Error(u.userPrincipalName + ' is synced from on-premises Active Directory; reset the password there.');
    Entra.assertResettable(u, 'reset the password');
    const ticket = a.ticketId ? Tickets.get(a.ticketId) : null;
    const password = Entra.randomPassword();
    const forceChange = a.forceChange !== false;
    try {
      Entra.graph('patch', '/users/' + encodeURIComponent(u.id), { passwordProfile: { password, forceChangePasswordNextSignIn: forceChange } });
    } catch (e) {
      if (e.code === 403) throw Entra.denied('reset the password', 'User-PasswordProfile.ReadWrite.All', e, u.userPrincipalName);
      throw e;
    }
    let signedOut = false;
    let signOutError = '';
    if (a.signOut) {
      try {
        Entra.graph('post', '/users/' + encodeURIComponent(u.id) + '/revokeSignInSessions', {});
        signedOut = true;
      } catch (e) {
        signOutError = e.message;
      }
    }
    Tickets.logEvent(ticket ? ticket.id : null, user.email, 'ms_password_reset', { upn: u.userPrincipalName, forceChange, signedOut });
    const out = { upn: u.userPrincipalName, displayName: u.displayName, forceChange, signedOut, signOutError };
    if (a.passwordLink !== false && PwPush.config().enabled) {
      try {
        out.link = PwPush.push(user, { payload: password, ticketId: ticket ? ticket.id : 0 }).url;
      } catch (e) {
        out.password = password;
        out.linkError = e.message;
      }
    } else out.password = password;
    return out;
  },

  /** Graph's method types → the path to delete them and a readable label. Passwords can't be removed this way. */
  METHOD_TYPES: {
    microsoftAuthenticatorAuthenticationMethod: { path: 'microsoftAuthenticatorMethods', label: 'Microsoft Authenticator' },
    phoneAuthenticationMethod: { path: 'phoneMethods', label: 'Phone' },
    softwareOathAuthenticationMethod: { path: 'softwareOathMethods', label: 'Authenticator app (codes)' },
    fido2AuthenticationMethod: { path: 'fido2Methods', label: 'Security key / passkey' },
    emailAuthenticationMethod: { path: 'emailMethods', label: 'Email (for password reset)' },
    temporaryAccessPassAuthenticationMethod: { path: 'temporaryAccessPassMethods', label: 'Temporary Access Pass' },
    windowsHelloForBusinessAuthenticationMethod: { path: 'windowsHelloForBusinessMethods', label: 'Windows Hello' },
    platformCredentialAuthenticationMethod: { path: 'platformCredentialMethods', label: 'Platform credential (Mac)' },
  },

  /** The sign-in methods registered for a user (phone numbers and emails partly hidden). */
  listMethods(id) {
    const r = Entra.graph('get', '/users/' + encodeURIComponent(id) + '/authentication/methods') || {};
    return (r.value || []).map((m) => {
      const type = String(m['@odata.type'] || '').replace('#microsoft.graph.', '');
      const t = Entra.METHOD_TYPES[type];
      const mask = (v, keep) => (v ? '•••' + String(v).slice(-keep) : '');
      let detail = m.displayName || m.model || m.deviceTag || '';
      if (type === 'phoneAuthenticationMethod') detail = [m.phoneType ? m.phoneType[0].toUpperCase() + m.phoneType.slice(1) : '', mask(String(m.phoneNumber || '').replace(/\D/g, ''), 4)].filter(Boolean).join(' ');
      if (type === 'emailAuthenticationMethod') detail = String(m.emailAddress || '').replace(/^(.).*(@.*)$/, '$1•••$2');
      return { id: m.id, type, path: t ? t.path : '', label: t ? t.label : type === 'passwordAuthenticationMethod' ? 'Password' : type.replace(/AuthenticationMethod$/, ''), detail, removable: !!t };
    });
  },

  /** For the MFA dialog: who is this and what have they registered? */
  methods(user, a) {
    const u = Entra.findUser(a.email);
    if (!u) return { found: false };
    const p = Entra.protection(u);
    if (p.protected) return { found: true, displayName: u.displayName, upn: u.userPrincipalName, enabled: u.accountEnabled !== false, methods: [], protected: true, protectedReason: p.reason };
    let methods = [];
    try {
      methods = Entra.listMethods(u.id).map(({ id, label, detail, removable }) => ({ id, label, detail, removable }));
    } catch (e) {
      if (e.code === 403) throw Entra.denied('see the sign-in methods', 'UserAuthenticationMethod.ReadWrite.All', e, u.userPrincipalName);
      throw e;
    }
    return { found: true, displayName: u.displayName, upn: u.userPrincipalName, enabled: u.accountEnabled !== false, methods };
  },

  /**
   * Remove sign-in methods so the person registers again. a: {email, ticketId, methodIds (all removable if empty),
   * signOut, tap: {minutes, once} | null, passwordLink}. The Temporary Access Pass is shown once or sent to
   * Password Pusher, never saved.
   */
  resetMfa(user, a) {
    const u = Entra.findUser(a.email);
    if (!u) throw new Error('No Microsoft account found for ' + a.email + '.');
    Entra.assertResettable(u, 'reset sign-in methods');
    const ticket = a.ticketId ? Tickets.get(a.ticketId) : null;
    const pickIds = Array.isArray(a.methodIds) && a.methodIds.length ? a.methodIds : null;
    let list;
    try {
      list = Entra.listMethods(u.id).filter((m) => m.removable && (!pickIds || pickIds.indexOf(m.id) >= 0));
    } catch (e) {
      if (e.code === 403) throw Entra.denied('change the sign-in methods', 'UserAuthenticationMethod.ReadWrite.All', e, u.userPrincipalName);
      throw e;
    }
    const removed = [];
    let pending = list;
    let errors = [];
    // The default method can't go while others remain, so whatever fails is tried again at the end.
    for (let round = 0; round < 3 && pending.length; round++) {
      const next = [];
      errors = [];
      for (const m of pending) {
        try {
          Entra.graph('delete', '/users/' + encodeURIComponent(u.id) + '/authentication/' + m.path + '/' + encodeURIComponent(m.id));
          removed.push(m);
        } catch (e) {
          if (e.code === 404) {
            removed.push(m);
            continue;
          }
          next.push(m);
          errors.push(m.label + (m.detail ? ' (' + m.detail + ')' : '') + ': ' + (e.code === 403 ? 'not allowed — ' + e.graph : e.graph || e.message));
        }
      }
      if (next.length === pending.length && round > 0) break;
      pending = next;
    }
    let signedOut = false;
    let signOutError = '';
    if (a.signOut !== false) {
      try {
        Entra.graph('post', '/users/' + encodeURIComponent(u.id) + '/revokeSignInSessions', {});
        signedOut = true;
      } catch (e) {
        signOutError = e.message;
      }
    }
    const out = { upn: u.userPrincipalName, displayName: u.displayName, removed: removed.map((m) => m.label + (m.detail ? ' (' + m.detail + ')' : '')), failed: errors, signedOut, signOutError };
    if (a.tap) {
      const minutes = Math.min(480, Math.max(10, Math.round(Number(a.tap.minutes)) || 60));
      try {
        const tap = Entra.graph('post', '/users/' + encodeURIComponent(u.id) + '/authentication/temporaryAccessPassMethods', { lifetimeInMinutes: minutes, isUsableOnce: a.tap.once !== false });
        out.tapMinutes = tap.lifetimeInMinutes || minutes;
        out.tapOnce = tap.isUsableOnce !== false;
        if (a.passwordLink !== false && PwPush.config().enabled) {
          try {
            out.link = PwPush.push(user, { payload: tap.temporaryAccessPass, ticketId: ticket ? ticket.id : 0, days: 1 }).url;
          } catch (e) {
            out.password = tap.temporaryAccessPass;
            out.linkError = e.message;
          }
        } else out.password = tap.temporaryAccessPass;
      } catch (e) {
        out.tapError = /policy|not enabled|disabled/i.test(e.graph || '') ? 'Temporary Access Pass is turned off for your organization (Entra → Authentication methods → Policies → Temporary Access Pass).' : e.message;
      }
    }
    Tickets.logEvent(ticket ? ticket.id : null, user.email, 'ms_mfa_reset', { upn: u.userPrincipalName, removed: out.removed, failed: errors.length, signedOut, tap: !!(out.link || out.password) });
    return out;
  },

  /** The provisioning job and rule of the Google Workspace app (looked up once, then remembered). */
  syncIds(refresh) {
    const c = Entra.config();
    if (!c.googleAppId) throw new Error('Add the Google Workspace enterprise app’s object ID in Settings to provision on demand.');
    const props = PropertiesService.getScriptProperties();
    const cached = props.getProperty(Entra.SYNC_KEY);
    if (cached && !refresh) {
      const ids = JSON.parse(cached);
      if (ids.app === c.googleAppId) return ids;
    }
    const sp = '/servicePrincipals/' + encodeURIComponent(c.googleAppId) + '/synchronization/jobs';
    const jobs = (Entra.graph('get', sp) || {}).value || [];
    if (!jobs.length) throw new Error('The Google Workspace app has no provisioning set up in Entra (Provisioning → Get started).');
    const job = jobs.find((j) => /google|gsuite|gapps/i.test(j.templateId || '')) || jobs[0];
    const schema = Entra.graph('get', sp + '/' + encodeURIComponent(job.id) + '/schema') || {};
    const rules = schema.synchronizationRules || [];
    const rule = rules.find((r) => /azure|entra/i.test(r.sourceDirectoryName || '') && (r.objectMappings || []).some((m) => /^user$/i.test(m.sourceObjectName || ''))) || rules[0];
    if (!rule) throw new Error('Could not read the Google Workspace app’s provisioning rules.');
    const ids = { app: c.googleAppId, jobId: job.id, ruleId: rule.id, status: (job.schedule && job.schedule.state) || '' };
    props.setProperty(Entra.SYNC_KEY, JSON.stringify(ids));
    return ids;
  },

  /** Read provision-on-demand's answer: {ok, message}. */
  readResult(res) {
    let info = res && res.value;
    try {
      if (typeof info === 'string') info = JSON.parse(info);
    } catch (e) {
      info = null;
    }
    const steps = [];
    const walk = (x) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) return x.forEach(walk);
      if (Array.isArray(x.provisioningSteps)) x.provisioningSteps.forEach((s) => steps.push(s));
      Object.keys(x).forEach((k) => k !== 'provisioningSteps' && typeof x[k] === 'object' && walk(x[k]));
    };
    walk(info);
    const st = (s) => String(s.status || '').toLowerCase();
    const failed = steps.find((s) => st(s) === 'failure' || st(s) === 'failed');
    if (failed) return { ok: false, message: String(failed.description || failed.name || 'Provisioning failed').slice(0, 400) };
    const skipped = steps.find((s) => st(s) === 'skipped');
    if (skipped) return { ok: false, message: String(skipped.description || 'Skipped: the person is not in scope for the Google Workspace app (check the group is assigned to it).').slice(0, 400) };
    if (steps.length) {
      const last = steps[steps.length - 1];
      return { ok: true, message: String(last.description || 'Sent to Google Workspace').slice(0, 400) };
    }
    return { ok: true, message: 'Sent to Google Workspace' };
  },

  /** Push the account to Google Workspace now. Retries while Entra catches up with a brand-new account. */
  provision(user, a) {
    const t = Tickets.get(a.ticketId);
    const st = Entra.state(t.id);
    if (!st) throw new Error('Create the Microsoft account first.');
    let ids = Entra.syncIds();
    const call = () =>
      Entra.graph('post', '/servicePrincipals/' + encodeURIComponent(ids.app) + '/synchronization/jobs/' + encodeURIComponent(ids.jobId) + '/provisionOnDemand', {
        parameters: [{ ruleId: ids.ruleId, subjects: [{ objectId: st.userId, objectTypeName: 'User' }] }],
      });
    let result = null;
    let lastErr = null;
    for (let attempt = 0; attempt < 4 && !result; attempt++) {
      try {
        result = Entra.readResult(call());
        // a brand-new user is sometimes "not found" or "out of scope" for a few seconds
        if (!result.ok && /not (be )?found|does not exist|scope/i.test(result.message) && attempt < 3) {
          result = null;
          if (Utilities.sleep) Utilities.sleep(5000);
        }
      } catch (e) {
        lastErr = e;
        if (e.code === 404 || /job|rule/i.test(e.graph || '')) ids = Entra.syncIds(true);
        if (attempt < 3 && Utilities.sleep) Utilities.sleep(4000);
      }
    }
    if (!result) result = { ok: false, message: lastErr ? lastErr.message : 'No answer from Microsoft.' };
    Db.withLock(() => {
      Tickets.logEvent(t.id, user.email, 'ms_google_provisioned', result);
      if (result.ok) {
        // tick off the matching checklist items
        Tasks.of(t.id)
          .filter((k) => !k.done && /\b(create|set up|make)\b.*\baccount\b/i.test(k.title))
          .forEach((k) => Tasks.update(user, { id: k.id, done: true }));
      }
    });
    return Object.assign({}, result, { state: Entra.state(t.id) });
  },

  /** SSO apps listed in Settings (e.g. Amazon Business): [{name, groupId, appId}]. */
  apps() {
    return (Settings.get().msApps || []).filter((x) => x && x.name && x.groupId);
  },
  app(name) {
    const a = Entra.apps().find((x) => x.name.toLowerCase() === String(name || '').trim().toLowerCase());
    if (!a) throw new Error('No app called “' + name + '” in Settings → Microsoft accounts → SSO apps.');
    return a;
  },

  /** Provisioning job and rule for an SSO app's enterprise app (cached). null when it has no provisioning. */
  appSync(appId, refresh) {
    const props = PropertiesService.getScriptProperties();
    const key = 'MS_SYNC_APP_' + appId;
    const cached = props.getProperty(key);
    if (cached && !refresh) return JSON.parse(cached);
    const sp = '/servicePrincipals/' + encodeURIComponent(appId) + '/synchronization/jobs';
    const jobs = (Entra.graph('get', sp) || {}).value || [];
    if (!jobs.length) {
      props.setProperty(key, 'null');
      return null;
    }
    const job = jobs[0];
    const schema = Entra.graph('get', sp + '/' + encodeURIComponent(job.id) + '/schema') || {};
    const rules = schema.synchronizationRules || [];
    const rule = rules.find((r) => /azure|entra/i.test(r.sourceDirectoryName || '') && (r.objectMappings || []).some((m) => /^user$/i.test(m.sourceObjectName || ''))) || rules[0];
    if (!rule) return null;
    const ids = { app: appId, jobId: job.id, ruleId: rule.id };
    props.setProperty(key, JSON.stringify(ids));
    return ids;
  },

  /** Which SSO apps this person has (by group membership). a: {email}. */
  appAccess(user, a) {
    const u = Entra.findUser(a.email);
    if (!u) throw new Error('No Microsoft account found for ' + a.email + '.');
    const apps = Entra.apps();
    let member = [];
    if (apps.length) {
      const r = Entra.graph('post', '/users/' + encodeURIComponent(u.id) + '/checkMemberGroups', { groupIds: apps.map((x) => x.groupId) }) || {};
      member = (r.value || []).map((x) => String(x).toLowerCase());
    }
    const p = Entra.protection(u);
    return {
      upn: u.userPrincipalName,
      displayName: u.displayName,
      protected: p.protected,
      protectedReason: p.reason,
      apps: apps.map((x) => ({ name: x.name, hasAccess: member.indexOf(x.groupId) >= 0, instant: !!x.appId })),
    };
  },

  /**
   * Give or take away an SSO app: add to / remove from its Entra group, then (when the enterprise app has
   * provisioning) provision on demand so the account is created in the app now. a: {email, app, remove, ticketId}.
   */
  setAppAccess(user, a) {
    const app = Entra.app(a.app);
    const u = Entra.findUser(a.email);
    if (!u) throw new Error('No Microsoft account found for ' + a.email + '.');
    Entra.assertResettable(u, a.remove ? 'remove ' + app.name + ' access' : 'give ' + app.name + ' access');
    const ticket = a.ticketId ? Tickets.get(a.ticketId) : null;
    const out = { app: app.name, upn: u.userPrincipalName, provisioned: false, message: '' };
    try {
      if (a.remove) Entra.graph('delete', '/groups/' + encodeURIComponent(app.groupId) + '/members/' + encodeURIComponent(u.id) + '/$ref', null, { allow404: true });
      else Entra.graph('post', '/groups/' + encodeURIComponent(app.groupId) + '/members/$ref', { '@odata.id': Entra.GRAPH + '/directoryObjects/' + u.id });
    } catch (e) {
      if (!a.remove && /already exist/i.test(e.graph || e.message)) {
        // already in the group: still provision below
      } else if (e.code === 403) throw Entra.denied((a.remove ? 'remove people from ' : 'add people to ') + 'the ' + app.name + ' group', 'GroupMember.ReadWrite.All', e, u.userPrincipalName);
      else throw e;
    }
    if (app.appId) {
      try {
        let ids = Entra.appSync(app.appId);
        if (!ids) out.message = app.name + ' has no automatic provisioning in Entra, so ' + (a.remove ? 'they lose access at their next sign-in.' : 'their account is set up when they first sign in with SSO.');
        else {
          let result = null;
          for (let attempt = 0; attempt < 3 && !result; attempt++) {
            try {
              result = Entra.readResult(
                Entra.graph('post', '/servicePrincipals/' + encodeURIComponent(ids.app) + '/synchronization/jobs/' + encodeURIComponent(ids.jobId) + '/provisionOnDemand', {
                  parameters: [{ ruleId: ids.ruleId, subjects: [{ objectId: u.id, objectTypeName: 'User' }] }],
                }),
              );
              // group changes take a few seconds to be seen by provisioning
              if (!a.remove && !result.ok && /scope|not (be )?found/i.test(result.message) && attempt < 2) {
                result = null;
                if (Utilities.sleep) Utilities.sleep(5000);
              }
            } catch (e) {
              if (attempt === 2) throw e;
              ids = Entra.appSync(app.appId, true) || ids;
              if (Utilities.sleep) Utilities.sleep(3000);
            }
          }
          out.provisioned = !!(result && result.ok);
          out.message = result ? result.message.replace(/Google Workspace/g, app.name) : '';
          if (a.remove && !out.provisioned) out.message = 'Removed from the group. Entra turns off their ' + app.name + ' account at its next provisioning cycle (usually within 40 minutes).';
        }
      } catch (e) {
        out.message = (e.code === 403 ? Entra.denied('provision ' + app.name, 'Synchronization.ReadWrite.All', e, u.userPrincipalName).message : e.message) + ' Entra will still do it at its next provisioning cycle (usually within 40 minutes).';
      }
    } else out.message = a.remove ? 'Removed from the group: they can’t sign in to ' + app.name + ' with SSO any more.' : 'Added to the group: they can sign in to ' + app.name + ' with SSO (Entra provisions it at its next cycle, if provisioning is set up).';
    Tickets.logEvent(ticket ? ticket.id : null, user.email, a.remove ? 'account_app_removed' : 'account_app_added', { email: u.userPrincipalName, app: app.name, provisioned: out.provisioned });
    return out;
  },

  /** Settings → Test connection. */
  test() {
    Entra.forget();
    const c = Entra.config();
    const out = { signIn: '', group: '', google: '' };
    Entra.token();
    out.signIn = 'Signed in to Microsoft';
    const roles = Entra.grantedRoles() || [];
    const line = (label, perms) => {
      const missing = perms.filter((p) => roles.indexOf(p) < 0);
      return (missing.length ? '✗ ' : '✓ ') + label + (missing.length ? ' — missing ' + missing.join(', ') : '');
    };
    out.permissions = [line('Create accounts', Entra.NEEDED.create), line('Password resets', Entra.NEEDED.password), line('MFA resets', Entra.NEEDED.mfa)];
    if (c.groupId) {
      const g = Entra.graph('get', '/groups/' + encodeURIComponent(c.groupId) + '?$select=displayName', null, { allow404: true });
      out.group = g ? 'New accounts go into “' + g.displayName + '”' : 'Group not found — check the group object ID';
    } else out.group = 'No group set: new accounts won’t be added to one';
    if (c.googleAppId) {
      try {
        const ids = Entra.syncIds(true);
        out.google = 'Google Workspace provisioning found' + (ids.status ? ' (status: ' + ids.status + ')' : '');
      } catch (e) {
        out.google = e.message;
      }
    } else out.google = 'No Google Workspace app set: provision on demand is off';
    return out;
  },
};
