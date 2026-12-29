import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk } from './fakes.mjs';

const MAILBOX = 'helpdesk@beth-tikvah.org';
const ADMIN = 'max.thalhammer@beth-tikvah.org';
const AGENT = 'david.levi@beth-tikvah.org';
const VP = 'vp@beth-tikvah.org';
const G = '11111111-2222-3333-4444-555555555555';
const SP = '99999999-8888-7777-6666-555555555555';
const AMZ_G = 'abababab-0000-0000-0000-000000000001';
const AMZ_SP = 'cdcdcdcd-0000-0000-0000-000000000002';
const isoIn = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

/** A small fake of Microsoft sign-in, Graph and Password Pusher. */
function setup({ configure = true } = {}) {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.ctx.Utilities.sleep = () => {};
  const g = { users: [{ id: 'u0', userPrincipalName: 'noa.katz@beth-tikvah.org', mail: 'noa.katz@beth-tikvah.org' }], deleted: ['noa.katz2@beth-tikvah.org'], members: [], calls: [], onDemand: [], posted: [], roles: ['User.ReadWrite.All', 'GroupMember.ReadWrite.All', 'Synchronization.ReadWrite.All', 'User-PasswordProfile.ReadWrite.All', 'UserAuthenticationMethod.ReadWrite.All', 'RoleManagement.Read.Directory'], roleAssign: { uadmin: ['Global Administrator'] }, eligible: {}, groupsOf: {}, pim: true };
  const res = (code, body) => ({ getResponseCode: () => code, getHeaders: () => ({}), getContentText: () => (body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body)) });
  hd.ctx.UrlFetchApp = {
    fetch(url, opts) {
      const method = String(opts.method || 'get').toLowerCase();
      g.calls.push(method + ' ' + url);
      if (/login\.microsoftonline\.com/.test(url)) {
        if (opts.payload.client_secret !== 's3cret') return res(401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' });
        g.tokens = (g.tokens || 0) + 1;
        g.token = 'h.' + Buffer.from(JSON.stringify({ roles: g.roles })).toString('base64url') + '.sig';
        return res(200, { access_token: g.token, expires_in: 3600 });
      }
      if (/pwpush/.test(url)) {
        g.pushed = JSON.parse(opts.payload).push.payload;
        return res(201, { html_url: 'https://pwpush.com/p/xyz' });
      }
      const sent = opts.headers.Authorization.replace('Bearer ', '');
      assert.ok(/^h\..+\.sig$/.test(sent));
      const tokenRoles = JSON.parse(Buffer.from(sent.split('.')[1], 'base64url').toString()).roles;
      const can = (p) => tokenRoles.indexOf(p) >= 0;
      if (/\/authentication\//.test(url) && !can('UserAuthenticationMethod.ReadWrite.All')) return res(403, { error: { code: 'accessDenied', message: 'Request Authorization failed' } });
      const path = decodeURIComponent(url.replace('https://graph.microsoft.com/v1.0', ''));
      const body = opts.payload ? JSON.parse(opts.payload) : null;
      let m;
      if (/^\/users\?.*\$search=/.test(path)) {
        assert.equal(opts.headers.ConsistencyLevel, 'eventual');
        const words = [...path.matchAll(/"displayName:([^"]+)"/g)].map((x) => x[1]);
        const has = (u, w) => String(u.displayName || '').toLowerCase().indexOf(w.toLowerCase()) >= 0;
        return res(200, { value: g.users.filter((u) => words.every((w) => has(u, w))) });
      }
      if ((m = path.match(/^\/users\?.*otherMails\/any\(x:x eq '([^']+)'\)/))) return res(200, { value: g.users.filter((u) => (u.otherMails || []).indexOf(m[1]) >= 0) });
      if ((m = path.match(/^\/users\?.*surname eq '([^']+)'/))) return res(200, { value: g.users.filter((u) => u.surname === m[1]) });
      if ((m = path.match(/^\/users\/(u\w+)\?\$select=id,displayName,userPrincipalName$/))) {
        const u = g.users.find((x) => x.id === m[1]);
        return u ? res(200, u) : res(404, { error: { code: 'Request_ResourceNotFound', message: 'not found' } });
      }
      if ((m = path.match(/^\/users\?.*startswith\((userPrincipalName|mail),'([^']+)'\)/))) return res(200, { value: g.users.filter((u) => String(u[m[1]] || '').startsWith(m[2])) });
      if (/^\/roleManagement\//.test(path) && !can('RoleManagement.Read.Directory')) return res(403, { error: { code: 'Authorization_RequestDenied', message: 'Insufficient privileges to complete the operation.' } });
      if ((m = path.match(/^\/roleManagement\/directory\/roleAssignments\?.*principalId eq '(\w+)'/))) return res(200, { value: (g.roleAssign[m[1]] || []).map((n) => ({ roleDefinition: { displayName: n } })) });
      if ((m = path.match(/^\/roleManagement\/directory\/roleEligibilitySchedules\?.*principalId eq '(\w+)'/))) {
        if (!g.pim) return res(400, { error: { code: 'AadPremiumLicenseRequired', message: 'The tenant needs an AAD Premium 2 license.' } });
        return res(200, { value: (g.eligible[m[1]] || []).map((n) => ({ roleDefinition: { displayName: n } })) });
      }
      if ((m = path.match(/^\/users\/(\w+)\/transitiveMemberOf\/microsoft\.graph\.group/))) return res(200, { value: g.groupsOf[m[1]] || [] });
      if ((m = path.match(/^\/users\/([^/?]+@[^/?]+)\?/))) {
        const u = g.users.find((x) => x.userPrincipalName === m[1]);
        return u ? res(200, u) : res(404, { error: { code: 'Request_ResourceNotFound', message: 'not found' } });
      }
      if ((m = path.match(/^\/users\?.*mail eq '([^']+)'/))) {
        assert.equal(opts.headers.ConsistencyLevel, 'eventual');
        return res(200, { value: g.users.filter((u) => u.mail === m[1]) });
      }
      if (method === 'patch' && (m = path.match(/^\/users\/(u\w+)$/))) {
        if (m[1] === 'uadmin') return res(403, { error: { code: 'Authorization_RequestDenied', message: 'Insufficient privileges to complete the operation.' } });
        g.patched = { id: m[1], body };
        return res(204, null);
      }
      if ((m = path.match(/^\/users\/(\w+)\/authentication\/methods$/))) {
        if (m[1] === 'uadmin') return res(403, { error: { code: 'Authorization_RequestDenied', message: 'Insufficient privileges to complete the operation.' } });
        return res(200, { value: g.methods });
      }
      if (method === 'delete' && (m = path.match(/^\/users\/\w+\/authentication\/(\w+)\/(.+)$/))) {
        const i = g.methods.findIndex((x) => x.id === m[2]);
        // the default (phone) can only go once it's the last one left
        if (g.methods[i].default && g.methods.filter((x) => !/password|email/.test(x['@odata.type'])).length > 1) return res(400, { error: { code: 'badRequest', message: 'Cannot delete the default method.' } });
        g.deleted_methods = (g.deleted_methods || []).concat(m[1] + '/' + m[2]);
        g.methods.splice(i, 1);
        return res(204, null);
      }
      if (method === 'post' && /temporaryAccessPassMethods$/.test(path)) {
        if (g.tapOff) return res(400, { error: { code: 'badRequest', message: 'Temporary access pass policy is not enabled for the user.' } });
        g.tapBody = body;
        return res(201, { id: 'tap1', temporaryAccessPass: 'TAP-9f3k2m', lifetimeInMinutes: body.lifetimeInMinutes, isUsableOnce: body.isUsableOnce });
      }
      if (method === 'post' && /\/revokeSignInSessions$/.test(path)) {
        g.revoked = path.split('/')[2];
        return res(200, { value: true });
      }
      if (method === 'post' && path === '/users') {
        g.posted.push(body);
        if (g.users.concat(g.deleted.map((x) => ({ userPrincipalName: x }))).some((u) => u.userPrincipalName === body.userPrincipalName)) return res(400, { error: { code: 'Request_BadRequest', message: 'Another object with the same value for property userPrincipalName already exists.' } });
        const u = Object.assign({ id: 'u' + (g.users.length + 1) }, body);
        g.users.push(u);
        return res(201, { id: u.id, userPrincipalName: u.userPrincipalName });
      }
      if (path === '/groups/' + G + '/members/$ref') {
        g.members.push(body['@odata.id'].split('/').pop());
        return res(204, null);
      }
      if ((m = path.match(/^\/users\/(\w+)\/checkMemberGroups$/))) return res(200, { value: body.groupIds.filter((gid) => ((g.groupMembers || {})[gid] || []).includes(m[1])) });
      if (method === 'post' && (m = path.match(/^\/groups\/([\w-]+)\/members\/\$ref$/)) && m[1] !== G) {
        g.groupMembers = g.groupMembers || {};
        const list = (g.groupMembers[m[1]] = g.groupMembers[m[1]] || []);
        const id = body['@odata.id'].split('/').pop();
        if (list.includes(id)) return res(400, { error: { code: 'Request_BadRequest', message: 'One or more added object references already exist for the following modified properties: members.' } });
        list.push(id);
        return res(204, null);
      }
      if (method === 'delete' && (m = path.match(/^\/groups\/([\w-]+)\/members\/(\w+)\/\$ref$/))) {
        const list = (g.groupMembers || {})[m[1]] || [];
        if (!list.includes(m[2])) return res(404, { error: { code: 'NotFound', message: 'not a member' } });
        list.splice(list.indexOf(m[2]), 1);
        return res(204, null);
      }
      if (path === '/servicePrincipals/' + AMZ_SP + '/synchronization/jobs') return res(200, { value: g.amzNoProvisioning ? [] : [{ id: 'amazon.job1', templateId: 'amazonBusiness' }] });
      if (path.startsWith('/groups/' + G)) return res(200, { displayName: 'Google Workspace users' });
      if (path === '/servicePrincipals/' + SP + '/synchronization/jobs') return res(200, { value: [{ id: 'gsuite.job1', templateId: 'gsuite', schedule: { state: 'Active' } }] });
      if (path.endsWith('/schema')) return res(200, { synchronizationRules: [{ id: 'rule-groups', sourceDirectoryName: 'Azure Active Directory', objectMappings: [{ sourceObjectName: 'Group' }] }, { id: 'rule-users', sourceDirectoryName: 'Azure Active Directory', objectMappings: [{ sourceObjectName: 'User' }] }] });
      if (path.endsWith('/provisionOnDemand')) {
        g.onDemand.push(body);
        // the first try: Entra hasn't caught up with the brand-new user yet
        const steps = g.onDemand.length === 1
          ? [{ name: 'EntryImport', status: 'Success' }, { name: 'EntryScoping', status: 'Skipped', description: 'The user is not in scope' }]
          : [{ name: 'EntryImport', status: 'Success' }, { name: 'EntryExport', status: 'Success', description: 'User was created in Google Workspace' }];
        return res(200, { key: 'StatusInfo', value: JSON.stringify([{ provisioningSteps: steps }]) });
      }
      return res(404, { error: { code: 'NotFound', message: 'no route ' + path } });
    },
  };
  hd.as(ADMIN);
  hd.api('saveUser', { email: AGENT, role: 'AGENT' });
  if (configure) hd.api('saveSettings', { msEnabled: true, msTenantId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', msClientId: 'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee', msClientSecret: 's3cret', msDomain: 'beth-tikvah.org', msGroupId: G, msGoogleAppId: SP });
  const typeId = hd.api('adminRequestTypes')[0].id;
  hd.as(VP);
  const t = hd.api('submitRequest', { typeId, answers: { first_name: 'Noa', last_name: 'Katz', role: 'Staff', job_title: 'Educator', department: 'Education', start_date: isoIn(10), personal_email: 'noa@gmail.com', access_needed: ['Google account (email)'] } });
  hd.as(AGENT);
  return { hd, g, t };
}

test('not set up: no Accounts card, and the API refuses', () => {
  const { hd, t } = setup({ configure: false });
  assert.equal(hd.api('getTicket', { id: t.id }).account, null);
  assert.throws(() => hd.api('entraPreview', { ticketId: t.id }), /not set up/);
});

test('settings keep the secret private and check the ids', () => {
  const { hd } = setup();
  hd.as(ADMIN);
  const s = hd.api('getSettings');
  assert.equal(s.msSecretSet, true);
  assert.ok(!JSON.stringify(s).includes('s3cret'), 'secret never sent back');
  assert.throws(() => hd.api('saveSettings', { msClientId: 'not-a-guid' }), /Client \(application\) ID/);
  const out = hd.api('testEntra');
  assert.match(out.group, /Google Workspace users/);
  assert.match(out.google, /provisioning found \(status: Active\)/);
  hd.api('saveSettings', { msClientSecret: 'wrong' });
  assert.throws(() => hd.api('testEntra'), /Invalid client secret/);
  hd.as(AGENT);
  assert.throws(() => hd.api('testEntra'), /administrators/);
});

test('create the Microsoft account, then provision it to Google on demand', () => {
  const { hd, g, t } = setup();
  let d = hd.api('getTicket', { id: t.id });
  assert.deepEqual(d.account, { state: null, offer: true });

  const p = hd.api('entraPreview', { ticketId: t.id });
  assert.equal(p.local, 'noa.katz2', 'noa.katz is taken, so a number goes after the last name');
  assert.equal(p.jobTitle, 'Educator');
  assert.equal(p.employeeType, 'Staff');
  assert.equal(p.personalEmail, 'noa@gmail.com');
  assert.equal(p.group, 'Google Workspace users');

  const out = hd.api('entraCreate', { ticketId: t.id, givenName: 'Noa', surname: 'Katz', local: p.local, jobTitle: 'Educator', department: 'Education', employeeType: 'Staff', personalEmail: 'noa@gmail.com' });
  // noa.katz2 was held by a recently deleted account → noa.katz3
  assert.equal(out.upn, 'noa.katz3@beth-tikvah.org');
  assert.equal(out.link, 'https://pwpush.com/p/xyz/r');
  assert.equal(out.password, undefined, 'password only goes to Password Pusher');
  const created = g.posted[g.posted.length - 1];
  assert.equal(created.passwordProfile.forceChangePasswordNextSignIn, true);
  assert.equal(created.passwordProfile.password, g.pushed);
  assert.match(g.pushed, /^(?=.*[A-Z])(?=.*[a-z])(?=.*\d)(?=.*[!@#$%*?-]).{16}$/);
  assert.deepEqual(created.otherMails, ['noa@gmail.com']);
  assert.equal(created.jobTitle, 'Educator');
  assert.deepEqual(g.members, ['u2'], 'added to the Google provisioning group');
  // the password is nowhere in the help desk's data
  const ss = hd.spreadsheet();
  const sheets = JSON.stringify(['Tickets', 'Messages', 'Events', 'Tasks', 'MailLog'].map((n) => ss.getSheetByName(n).data)) + JSON.stringify([...hd.props.entries()].filter(([k]) => k !== 'MS_CLIENT_SECRET'));
  assert.ok(!sheets.includes(g.pushed));
  assert.throws(() => hd.api('entraCreate', { ticketId: t.id, givenName: 'Noa', surname: 'Katz' }), /already created/);

  const prov = hd.api('entraProvision', { ticketId: t.id });
  assert.equal(prov.ok, true);
  assert.match(prov.message, /created in Google Workspace/);
  assert.equal(g.onDemand.length, 2, 'retried while Entra caught up');
  assert.deepEqual(g.onDemand[1], { parameters: [{ ruleId: 'rule-users', subjects: [{ objectId: 'u2', objectTypeName: 'User' }] }] });

  d = hd.api('getTicket', { id: t.id });
  assert.equal(d.account.state.upn, 'noa.katz3@beth-tikvah.org');
  assert.equal(d.account.state.google.ok, true);
  assert.equal(d.tasks.find((x) => /^Create Google account/.test(x.title)).done, true, 'matching task ticked');
  assert.ok(d.events.some((e) => e.type === 'ms_account_created') && d.events.some((e) => e.type === 'ms_google_provisioned'));
});

test('without Password Pusher the password comes back once', () => {
  const { hd, g, t } = setup();
  const out = hd.api('entraCreate', { ticketId: t.id, givenName: 'José', surname: "O'Brien", passwordLink: false });
  assert.equal(out.upn, 'jose.obrien@beth-tikvah.org');
  assert.equal(out.password, g.posted[0].passwordProfile.password);
  assert.equal(out.link, undefined);
});

test('reset a Microsoft password: new temporary password in a link, optional sign-out', () => {
  const { hd, g, t } = setup();
  g.users.push({ id: 'u7', userPrincipalName: 'sarah.gold@beth-tikvah.org', mail: 'sgold@beth-tikvah.org', displayName: 'Sarah Gold', accountEnabled: true });
  g.users.push({ id: 'uadmin', userPrincipalName: 'it.admin@beth-tikvah.org', displayName: 'IT Admin' });
  g.users.push({ id: 'u8', userPrincipalName: 'old.ad@beth-tikvah.org', onPremisesSyncEnabled: true });
  // found by alias too
  const who = hd.api('entraLookup', { email: 'sgold@beth-tikvah.org' });
  assert.deepEqual({ ...who }, { found: true, displayName: 'Sarah Gold', upn: 'sarah.gold@beth-tikvah.org', jobTitle: '', enabled: true, synced: false, protected: false, protectedReason: '' });
  assert.equal(hd.api('entraLookup', { email: 'nobody@beth-tikvah.org' }).found, false);

  const out = hd.api('entraResetPassword', { ticketId: t.id, email: 'sgold@beth-tikvah.org', signOut: true });
  assert.equal(out.upn, 'sarah.gold@beth-tikvah.org');
  assert.equal(out.link, 'https://pwpush.com/p/xyz/r');
  assert.equal(out.password, undefined);
  assert.equal(out.signedOut, true);
  assert.equal(g.revoked, 'u7');
  assert.equal(g.patched.id, 'u7');
  assert.equal(g.patched.body.passwordProfile.forceChangePasswordNextSignIn, true);
  assert.equal(g.patched.body.passwordProfile.password, g.pushed);
  const ss = hd.spreadsheet();
  assert.ok(!JSON.stringify(['Tickets', 'Events', 'Messages'].map((n) => ss.getSheetByName(n).data)).includes(g.pushed), 'password never stored');
  const ev = hd.api('getTicket', { id: t.id }).events.find((e) => e.type === 'ms_password_reset');
  assert.deepEqual({ ...ev.data }, { upn: 'sarah.gold@beth-tikvah.org', forceChange: true, signedOut: true });

  // no forced change, no link → shown once
  const out2 = hd.api('entraResetPassword', { email: 'sarah.gold@beth-tikvah.org', forceChange: false, passwordLink: false });
  assert.equal(g.patched.body.passwordProfile.forceChangePasswordNextSignIn, false);
  assert.equal(out2.password, g.patched.body.passwordProfile.password);
  // Microsoft protects admins; on-prem accounts are refused; unknown accounts too
  assert.throws(() => hd.api('entraResetPassword', { email: 'it.admin@beth-tikvah.org' }), /won’t reset the password for it\.admin@beth-tikvah\.org: Global Administrator/);
  assert.throws(() => hd.api('entraResetPassword', { email: 'old.ad@beth-tikvah.org' }), /on-premises/);
  assert.throws(() => hd.api('entraResetPassword', { email: 'nobody@beth-tikvah.org' }), /No Microsoft account/);
  // requesters can't
  hd.as(VP);
  assert.throws(() => hd.api('entraResetPassword', { email: 'sarah.gold@beth-tikvah.org' }), /agents/);
});

test('reset MFA: lists methods, removes them (default last), signs out, optional Temporary Access Pass', () => {
  const { hd, g, t } = setup();
  g.users.push({ id: 'u7', userPrincipalName: 'sarah.gold@beth-tikvah.org', displayName: 'Sarah Gold', accountEnabled: true });
  g.users.push({ id: 'uadmin', userPrincipalName: 'it.admin@beth-tikvah.org', displayName: 'IT Admin' });
  g.methods = [
    { '@odata.type': '#microsoft.graph.passwordAuthenticationMethod', id: 'pw' },
    { '@odata.type': '#microsoft.graph.phoneAuthenticationMethod', id: 'ph1', phoneType: 'mobile', phoneNumber: '+1 416 555 0123', default: true },
    { '@odata.type': '#microsoft.graph.microsoftAuthenticatorAuthenticationMethod', id: 'ma1', displayName: 'iPhone 15' },
    { '@odata.type': '#microsoft.graph.emailAuthenticationMethod', id: 'em1', emailAddress: 'sarah@gmail.com' },
  ];
  const look = hd.api('entraMethods', { email: 'sarah.gold@beth-tikvah.org' });
  assert.deepEqual(look.methods.map((m) => [m.label, m.detail, m.removable]), [
    ['Password', '', false],
    ['Phone', 'Mobile •••0123', true],
    ['Microsoft Authenticator', 'iPhone 15', true],
    ['Email (for password reset)', 's•••@gmail.com', true],
  ]);
  assert.ok(!JSON.stringify(look).includes('416 555'), 'phone number partly hidden');

  // keep the email method; remove phone + authenticator; issue a TAP
  const out = hd.api('entraResetMfa', { ticketId: t.id, email: 'sarah.gold@beth-tikvah.org', methodIds: ['ph1', 'ma1'], tap: { minutes: 90, once: true } });
  assert.deepEqual(out.removed, ['Microsoft Authenticator (iPhone 15)', 'Phone (Mobile •••0123)'], 'default phone removed after the others');
  assert.deepEqual(g.methods.map((m) => m.id), ['pw', 'em1']);
  assert.deepEqual(g.deleted_methods, ['microsoftAuthenticatorMethods/ma1', 'phoneMethods/ph1']);
  assert.equal(out.failed.length, 0);
  assert.equal(out.signedOut, true, 'signs out by default');
  assert.equal(g.revoked, 'u7');
  assert.deepEqual(g.tapBody, { lifetimeInMinutes: 90, isUsableOnce: true });
  assert.equal(g.pushed, 'TAP-9f3k2m');
  assert.equal(out.link, 'https://pwpush.com/p/xyz/r');
  assert.equal(out.password, undefined);
  const ss = hd.spreadsheet();
  assert.ok(!JSON.stringify(['Tickets', 'Events', 'Messages'].map((n) => ss.getSheetByName(n).data)).includes('TAP-9f3k2m'), 'TAP never stored');
  const ev = hd.api('getTicket', { id: t.id }).events.find((e) => e.type === 'ms_mfa_reset');
  assert.equal(ev.data.tap, true);
  assert.equal(ev.data.removed.length, 2);

  // TAP policy off → methods still reset, with a clear note
  g.tapOff = true;
  const out2 = hd.api('entraResetMfa', { email: 'sarah.gold@beth-tikvah.org', signOut: false, tap: { minutes: 60 } });
  assert.deepEqual(out2.removed, ['Email (for password reset) (s•••@gmail.com)']);
  assert.match(out2.tapError, /turned off for your organization/);
  assert.equal(out2.signedOut, false);
  assert.throws(() => hd.api('entraResetMfa', { email: 'it.admin@beth-tikvah.org' }), /: Global Administrator\./);
  hd.as(VP);
  assert.throws(() => hd.api('entraResetMfa', { email: 'sarah.gold@beth-tikvah.org' }), /agents/);
});

test('a permission missing from the token is named; a newly granted one is picked up without waiting', () => {
  const { hd, g } = setup();
  g.users.push({ id: 'u7', userPrincipalName: 'sarah.gold@beth-tikvah.org', displayName: 'Sarah Gold' });
  g.methods = [{ '@odata.type': '#microsoft.graph.microsoftAuthenticatorAuthenticationMethod', id: 'ma1' }];
  g.roles = g.roles.filter((r) => r !== 'UserAuthenticationMethod.ReadWrite.All');
  hd.as(ADMIN);
  const t1 = hd.api('testEntra');
  assert.deepEqual(t1.permissions, ['✓ Create accounts', '✓ Password resets', '✗ MFA resets — missing UserAuthenticationMethod.ReadWrite.All']);
  hd.as(AGENT);
  assert.throws(() => hd.api('entraMethods', { email: 'sarah.gold@beth-tikvah.org' }), /doesn’t have the UserAuthenticationMethod\.ReadWrite\.All permission yet.*Application permission/);
  // the admin grants it in Entra; the help desk still holds the old token → refused once, new token, works
  g.roles.push('UserAuthenticationMethod.ReadWrite.All');
  const before = g.tokens;
  const r = hd.api('entraMethods', { email: 'sarah.gold@beth-tikvah.org' });
  assert.equal(r.methods.length, 1);
  assert.equal(g.tokens, before + 1, 'fetched a fresh token after the refusal');
});

test('SAFEGUARD: only Global Administrators (direct, eligible, via group) are off-limits; other admins, owners and listed accounts are not', () => {
  const { hd, g } = setup();
  const add = (id, upn) => g.users.push({ id, userPrincipalName: upn, mail: upn, displayName: upn.split('@')[0] });
  add('ua', 'global.admin@beth-tikvah.org');
  add('ue', 'eligible.admin@beth-tikvah.org');
  add('ug', 'group.admin@beth-tikvah.org');
  add('uu', 'user.admin@beth-tikvah.org');
  add('ur', 'role.group@beth-tikvah.org');
  add('uo', 'max.thalhammer@beth-tikvah.org'); // a help desk owner
  add('ul', 'breakglass@beth-tikvah.org');
  add('uok', 'regular.staff@beth-tikvah.org');
  g.roleAssign.ua = ['Global Administrator'];
  g.eligible.ue = ['Global Administrator'];
  g.groupsOf.ug = [{ id: 'gStaff', displayName: 'Staff', isAssignableToRole: false }, { id: 'gGA', displayName: 'Tenant Admins', isAssignableToRole: true }];
  g.roleAssign.gGA = ['Global Administrator'];
  g.roleAssign.uu = ['User Administrator'];
  g.eligible.uu = ['Helpdesk Administrator'];
  g.groupsOf.ur = [{ id: 'gIT', displayName: 'IT Admins', isAssignableToRole: true }];
  g.roleAssign.gIT = ['Groups Administrator'];
  g.methods = [{ '@odata.type': '#microsoft.graph.microsoftAuthenticatorAuthenticationMethod', id: 'ma1' }];
  hd.as(ADMIN);
  hd.api('saveSettings', { msProtected: 'Breakglass@beth-tikvah.org' }); // old setting: no longer protects anyone
  hd.as(AGENT); // a regular agent
  const expect = {
    'global.admin@beth-tikvah.org': /: Global Administrator\./,
    'eligible.admin@beth-tikvah.org': /eligible for Global Administrator/,
    'group.admin@beth-tikvah.org': /Global Administrator through the group “Tenant Admins”/,
  };
  for (const [email, re] of Object.entries(expect)) {
    g.patched = null;
    const before = g.methods.length;
    assert.throws(() => hd.api('entraResetPassword', { email }), re, email);
    assert.throws(() => hd.api('entraResetMfa', { email }), re, email);
    assert.throws(() => hd.api('entraSignOut', { email, microsoft: true }), re, email);
    assert.equal(g.patched, null, 'no password change sent for ' + email);
    assert.equal(g.methods.length, before, 'no method removed for ' + email);
    assert.equal(hd.api('entraLookup', { email }).protected, true);
    const m = hd.api('entraMethods', { email });
    assert.equal(m.protected, true);
    assert.deepEqual(m.methods, [], 'methods of protected accounts aren’t listed');
  }
  for (const [email, id] of [['user.admin@beth-tikvah.org', 'uu'], ['role.group@beth-tikvah.org', 'ur'], ['max.thalhammer@beth-tikvah.org', 'uo'], ['breakglass@beth-tikvah.org', 'ul']]) {
    assert.equal(hd.api('entraLookup', { email }).protected, false, email);
    g.patched = null;
    hd.api('entraResetPassword', { email });
    assert.equal(g.patched.id, id, email + ' can be reset');
  }
  // without PIM licensing the eligibility check is skipped, not fatal
  g.pim = false;
  assert.equal(hd.api('entraLookup', { email: 'regular.staff@beth-tikvah.org' }).protected, false);
  hd.api('entraResetPassword', { email: 'regular.staff@beth-tikvah.org' });
  assert.equal(g.patched.id, 'uok', 'regular staff can still be reset');
  // fail closed: without the role-reading permission nobody can be reset
  g.roles = g.roles.filter((r) => r !== 'RoleManagement.Read.Directory');
  hd.props.delete('MS_TOKEN'); // a token issued after the permission was removed
  g.patched = null;
  assert.throws(() => hd.api('entraResetPassword', { email: 'regular.staff@beth-tikvah.org' }), /couldn’t check admin roles.*RoleManagement\.Read\.Directory.*blocked to be safe/);
  assert.equal(g.patched, null);
  hd.as(ADMIN);
  assert.match(hd.api('testEntra').permissions[1], /✗ Password resets — missing RoleManagement\.Read\.Directory/);
});

test('before creating, the card searches Microsoft for this person; an existing account can be linked instead', () => {
  const { hd, g, t } = setup();
  g.users.splice(0, g.users.length);
  g.users.push(
    { id: 'u71', displayName: 'Noa Katz', givenName: 'Noa', surname: 'Katz', userPrincipalName: 'noa.katz@beth-tikvah.org', jobTitle: 'Volunteer', accountEnabled: false, otherMails: [] },
    { id: 'u72', displayName: 'N. Katz-Levi', surname: 'Katz-Levi', userPrincipalName: 'nkl@beth-tikvah.org', otherMails: ['noa@gmail.com'] },
    { id: 'u73', displayName: 'Ari Katz', surname: 'Katz', userPrincipalName: 'ari.katz@beth-tikvah.org', otherMails: [] }
  );
  const m = hd.api('entraMatches', { ticketId: t.id });
  assert.equal(m.name, 'Noa Katz');
  assert.deepEqual(m.candidates.map((c) => c.upn), ['noa.katz@beth-tikvah.org', 'nkl@beth-tikvah.org', 'ari.katz@beth-tikvah.org']);
  assert.deepEqual(m.candidates[0].reasons, ['name matches', 'sign-in starts noa.katz', 'same last name']);
  assert.equal(m.candidates[0].enabled, false);
  assert.deepEqual(m.candidates[1].reasons, ['has their personal email']);
  assert.equal(m.candidates[2].strong, false, 'a last-name-only match is weak');
  assert.equal(m.group, 'Google Workspace users');

  // link the existing account and add it to the Google group
  const out = hd.api('entraLink', { ticketId: t.id, userId: 'u71', addToGroup: true });
  assert.equal(out.state.upn, 'noa.katz@beth-tikvah.org');
  assert.equal(out.state.linked, true);
  assert.ok(g.members.indexOf('u71') >= 0);
  const d = hd.api('getTicket', { id: t.id });
  assert.equal(d.account.state.upn, 'noa.katz@beth-tikvah.org');
  assert.ok(d.events.some((e) => e.type === 'ms_account_linked'));

  // linked by mistake → unlink, and the search is offered again
  hd.api('entraUnlink', { ticketId: t.id });
  assert.equal(hd.api('getTicket', { id: t.id }).account.state, null);
  assert.throws(() => hd.api('entraUnlink', { ticketId: t.id }), /Only a linked/);

  // nobody like them
  g.users.splice(0, g.users.length);
  assert.deepEqual(hd.api('entraMatches', { ticketId: t.id }).candidates, []);
  // requesters can't search the directory
  hd.as(VP);
  assert.throws(() => hd.api('entraMatches', { ticketId: t.id }));
});

test('Google Workspace is searched too: Google-only people can get a Microsoft account at the same address; other people’s Google addresses are protected', () => {
  const { hd, g, t } = setup();
  g.users.splice(0, g.users.length);
  g.users.push({ id: 'u81', displayName: 'Ari Katz', surname: 'Katz', userPrincipalName: 'ari.katz@beth-tikvah.org', otherMails: [] });
  const dir = [
    { name: 'Ari Katz', email: 'ari.katz@beth-tikvah.org' },
    { name: 'Noa Katz', email: 'nkatz@beth-tikvah.org' },
    { name: 'Noa Katz (choir)', email: 'noa.katz@beth-tikvah.org' },
    { name: 'Dov Cohen', email: 'dov@beth-tikvah.org', other: ['noa@gmail.com'] },
  ];
  const queries = [];
  hd.ctx.People = {
    People: {
      searchDirectoryPeople: (o) => {
        queries.push(o.query);
        assert.equal(JSON.stringify(o.sources), '["DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE"]');
        const q = o.query.toLowerCase();
        const hit = dir.filter((p) => q.split(' ').every((w) => p.name.toLowerCase().includes(w) || p.email === q || (p.other || []).includes(q)));
        return { people: hit.map((p) => ({ names: [{ displayName: p.name }], emailAddresses: [{ value: p.email, metadata: { primary: true } }].concat((p.other || []).map((v) => ({ value: v }))) })) };
      },
    },
  };
  const m = hd.api('entraMatches', { ticketId: t.id });
  assert.ok(queries.includes('Noa Katz') && queries.includes('noa@gmail.com'));
  assert.equal(m.candidates[0].upn, 'ari.katz@beth-tikvah.org');
  assert.equal(m.candidates[0].inGoogle, true);
  assert.deepEqual(m.googleOnly.map((x) => x.email).sort(), ['dov@beth-tikvah.org', 'nkatz@beth-tikvah.org', 'noa.katz@beth-tikvah.org']);
  const nk = m.googleOnly.find((x) => x.email === 'nkatz@beth-tikvah.org');
  assert.equal(nk.strong, true);
  assert.equal(nk.canCreate, true);
  assert.equal(nk.local, 'nkatz');
  assert.deepEqual(m.googleOnly.find((x) => x.email === 'dov@beth-tikvah.org').reasons, ['has their personal email']);

  // the suggested new address skips noa.katz@, which a different Google account uses
  assert.equal(hd.api('entraPreview', { ticketId: t.id }).local, 'noa.katz2');
  // creating noa.katz@ without choosing to attach is refused
  assert.throws(() => hd.api('entraCreate', { ticketId: t.id, givenName: 'Noa', surname: 'Katz', local: 'noa.katz' }), /already a Google Workspace account \(Noa Katz \(choir\)\)/);
  // attaching to their own Google account works
  const out = hd.api('entraCreate', { ticketId: t.id, givenName: 'Noa', surname: 'Katz', local: 'nkatz', attachGoogle: 'nkatz@beth-tikvah.org' });
  assert.equal(out.upn, 'nkatz@beth-tikvah.org');

  // linking someone who is already in Google leaves the provisioning group alone
  hd.api('entraLink', { ticketId: t.id, userId: 'u81', addToGroup: true });
  const st = hd.api('getTicket', { id: t.id }).account.state;
  assert.equal(st.upn, 'ari.katz@beth-tikvah.org');
  assert.equal(st.inGoogle, true);
  assert.ok(g.members.indexOf('u81') < 0, 'not added to the group');

  // directory sharing off: Microsoft results still come back, with a clear note
  hd.ctx.People.People.searchDirectoryPeople = () => {
    throw new Error('PERMISSION_DENIED: Directory sharing is disabled');
  };
  const t2 = (() => {
    hd.as(VP);
    const typeId = hd.api('requestTypes')[0].id;
    const x = hd.api('submitRequest', { typeId, answers: { first_name: 'Eli', last_name: 'Stern', role: 'Staff', start_date: new Date(Date.now() + 864e6).toISOString().slice(0, 10), personal_email: 'eli@gmail.com', access_needed: ['Google account (email)'] } });
    hd.as(AGENT);
    return x;
  })();
  const m2 = hd.api('entraMatches', { ticketId: t2.id });
  assert.match(m2.googleError, /contact sharing/);
  assert.deepEqual(m2.googleOnly, []);
});

test('reactivate: blocked Microsoft sign-in and suspended Google accounts, with the same safeguard as resets', () => {
  const { hd, g, t } = setup();
  g.users.splice(0, g.users.length);
  g.users.push(
    { id: 'u91', displayName: 'Noa Katz', surname: 'Katz', userPrincipalName: 'noa.katz@beth-tikvah.org', accountEnabled: false, otherMails: [] },
    { id: 'uadmin', displayName: 'Boss Katz', surname: 'Katz', userPrincipalName: 'boss@beth-tikvah.org', accountEnabled: false, otherMails: [] }
  );
  const gusers = {
    'noa.katz@beth-tikvah.org': { primaryEmail: 'noa.katz@beth-tikvah.org', name: { fullName: 'Noa Katz', familyName: 'Katz' }, suspended: true },
    'boss@beth-tikvah.org': { primaryEmail: 'boss@beth-tikvah.org', name: { fullName: 'Boss Katz', familyName: 'Katz' }, suspended: true },
    'gadmin@beth-tikvah.org': { primaryEmail: 'gadmin@beth-tikvah.org', name: { fullName: 'G Admin Katz', familyName: 'Katz' }, suspended: true, isAdmin: true },
    'nkatz@beth-tikvah.org': { primaryEmail: 'nkatz@beth-tikvah.org', name: { fullName: 'Noa Katz', familyName: 'Katz' }, suspended: true },
  };
  const updates = [];
  let allowed = false;
  hd.ctx.People = { People: { searchDirectoryPeople: () => ({ people: [] }) } }; // suspended people are hidden from the directory
  hd.ctx.AdminDirectory = {
    Users: {
      list: (o) => {
        if (!allowed) throw new Error('Not Authorized to access this resource/api');
        const fam = (String(o.query || '').match(/familyName:'([^']+)'/) || [])[1];
        return { users: Object.values(gusers).filter((u) => !fam || u.name.familyName === fam) };
      },
      get: (email) => {
        if (!gusers[email]) throw new Error('Resource Not Found: userKey');
        return gusers[email];
      },
      update: (body, email) => {
        updates.push([email, body.suspended]);
        gusers[email].suspended = body.suspended;
        return gusers[email];
      },
    },
  };
  // no admin role yet: Google suspensions can't be read or changed, with a clear message
  assert.throws(() => hd.api('entraReactivate', { ticketId: t.id, email: 'noa.katz@beth-tikvah.org', google: true }), /Google admin role/);
  allowed = true;
  hd.g('Entra._gaAvail = null');

  const m = hd.api('entraMatches', { ticketId: t.id });
  const noa = m.candidates.find((x) => x.upn === 'noa.katz@beth-tikvah.org');
  assert.equal(noa.enabled, false);
  assert.equal(noa.inGoogle, true);
  assert.equal(noa.googleSuspended, true);
  const nk = m.googleOnly.find((x) => x.email === 'nkatz@beth-tikvah.org');
  assert.ok(nk && nk.suspended, 'suspended Google-only people are found through the admin search');

  // link + reactivate both
  hd.api('entraLink', { ticketId: t.id, userId: 'u91' });
  assert.deepEqual(hd.api('entraStatus', { ticketId: t.id }), { microsoft: { enabled: false }, google: { exists: true, suspended: true, archived: false } });
  const r = hd.api('entraReactivate', { ticketId: t.id, email: 'noa.katz@beth-tikvah.org', microsoft: true, google: true });
  assert.deepEqual(r, { microsoft: true, google: true });
  assert.deepEqual(g.patched, { id: 'u91', body: { accountEnabled: true } });
  assert.deepEqual(updates, [['noa.katz@beth-tikvah.org', false]]);
  assert.ok(hd.api('getTicket', { id: t.id }).events.some((e) => e.type === 'account_reactivated'));

  // safeguard: Microsoft admins (either side), Google admins
  assert.throws(() => hd.api('entraReactivate', { ticketId: t.id, email: 'boss@beth-tikvah.org', microsoft: true }), /won’t turn sign-in back on .* Global Administrator/);
  assert.throws(() => hd.api('entraReactivate', { ticketId: t.id, email: 'boss@beth-tikvah.org', google: true }), /won’t unsuspend the Google account .* Global Administrator/);
  assert.throws(() => hd.api('entraReactivate', { ticketId: t.id, email: 'gadmin@beth-tikvah.org', google: true }), /Google super admin account/);
  assert.equal(updates.length, 1);
  // requesters can't
  hd.as(VP);
  assert.throws(() => hd.api('entraReactivate', { ticketId: t.id, email: 'nkatz@beth-tikvah.org', google: true }));
});

test('Google groups and OU: view, add, remove, move — with off-limits groups/OUs and admins refused', () => {
  const { hd, g, t } = setup();
  g.users.splice(0, g.users.length);
  g.users.push({ id: 'u95', displayName: 'Noa Katz', userPrincipalName: 'noa.katz@beth-tikvah.org', otherMails: [] }, { id: 'uadmin', displayName: 'Boss', userPrincipalName: 'boss@beth-tikvah.org', otherMails: [] });
  const gu = {
    'noa.katz@beth-tikvah.org': { primaryEmail: 'noa.katz@beth-tikvah.org', name: { fullName: 'Noa Katz' }, orgUnitPath: '/Staff' },
    'boss@beth-tikvah.org': { primaryEmail: 'boss@beth-tikvah.org', name: { fullName: 'Boss' }, orgUnitPath: '/Staff' },
    'gadmin@beth-tikvah.org': { primaryEmail: 'gadmin@beth-tikvah.org', name: { fullName: 'G Admin' }, orgUnitPath: '/Staff', isAdmin: true },
    'it@beth-tikvah.org': { primaryEmail: 'it@beth-tikvah.org', name: { fullName: 'IT' }, orgUnitPath: '/Admins/IT' },
  };
  const groups = { 'staff@beth-tikvah.org': ['noa.katz@beth-tikvah.org'], 'admins@beth-tikvah.org': ['noa.katz@beth-tikvah.org'], 'teachers@beth-tikvah.org': [] };
  hd.ctx.AdminDirectory = {
    Users: {
      list: () => ({ users: [] }),
      get: (e) => {
        if (!gu[e]) throw new Error('Resource Not Found: userKey');
        return gu[e];
      },
      update: (b, e) => Object.assign(gu[e], b),
    },
    Groups: {
      list: (o) => ({ groups: Object.keys(groups).filter((k) => !o.userKey || groups[k].includes(o.userKey)).map((k) => ({ email: k, name: k.split('@')[0] })) }),
    },
    Members: {
      insert: (m, gk) => {
        if (groups[gk].includes(m.email)) throw new Error('Member already exists.');
        groups[gk].push(m.email);
      },
      remove: (gk, mk) => (groups[gk] = groups[gk].filter((x) => x !== mk)),
    },
    Orgunits: { list: () => ({ organizationUnits: [{ orgUnitPath: '/Staff' }, { orgUnitPath: '/Volunteers' }, { orgUnitPath: '/Admins' }, { orgUnitPath: '/Admins/IT' }] }) },
  };
  hd.as(ADMIN);
  assert.throws(() => hd.api('saveSettings', { gProtectedOUs: 'Admins' }), /starting with \//);
  hd.api('saveSettings', { gProtectedGroups: 'admins@beth-tikvah.org', gProtectedOUs: '/Admins/' });
  hd.as(AGENT);
  const em = 'noa.katz@beth-tikvah.org';
  let p = hd.api('googleProfile', { ticketId: t.id, email: em });
  assert.equal(p.orgUnitPath, '/Staff');
  assert.deepEqual(p.groups.map((x) => [x.email, x.locked]), [['admins@beth-tikvah.org', true], ['staff@beth-tikvah.org', false]]);
  assert.deepEqual(p.addable.map((x) => x.email), ['teachers@beth-tikvah.org']);
  assert.deepEqual(p.orgUnits.filter((o) => o.locked).map((o) => o.path), ['/Admins', '/Admins/IT']);

  p = hd.api('googleAddGroup', { ticketId: t.id, email: em, group: 'teachers@beth-tikvah.org' });
  assert.ok(groups['teachers@beth-tikvah.org'].includes(em));
  p = hd.api('googleRemoveGroup', { ticketId: t.id, email: em, group: 'staff@beth-tikvah.org' });
  assert.ok(!groups['staff@beth-tikvah.org'].includes(em));
  p = hd.api('googleMoveOU', { ticketId: t.id, email: em, path: '/Volunteers' });
  assert.equal(gu[em].orgUnitPath, '/Volunteers');
  assert.equal(p.orgUnitPath, '/Volunteers');
  const types = hd.api('getTicket', { id: t.id }).events.map((e) => e.type);
  assert.ok(['google_group_added', 'google_group_removed', 'google_ou_moved'].every((x) => types.includes(x)));

  // guardrails
  assert.throws(() => hd.api('googleRemoveGroup', { ticketId: t.id, email: em, group: 'admins@beth-tikvah.org' }), /off-limits/);
  assert.throws(() => hd.api('googleAddGroup', { ticketId: t.id, email: em, group: 'admins@beth-tikvah.org' }), /off-limits/);
  assert.throws(() => hd.api('googleMoveOU', { ticketId: t.id, email: em, path: '/Admins/IT' }), /off-limits/);
  assert.throws(() => hd.api('googleMoveOU', { ticketId: t.id, email: 'it@beth-tikvah.org', path: '/Staff' }), /off-limits/);
  assert.throws(() => hd.api('googleAddGroup', { ticketId: t.id, email: 'gadmin@beth-tikvah.org', group: 'teachers@beth-tikvah.org' }), /Google super admin account/);
  assert.throws(() => hd.api('googleMoveOU', { ticketId: t.id, email: 'boss@beth-tikvah.org', path: '/Volunteers' }), /Global Administrator/);
  assert.equal(gu['boss@beth-tikvah.org'].orgUnitPath, '/Staff');
  // viewing an admin is fine (read only)
  assert.equal(hd.api('googleProfile', { ticketId: t.id, email: 'gadmin@beth-tikvah.org' }).isAdmin, true);
  // requesters can't
  hd.as(VP);
  assert.throws(() => hd.api('googleProfile', { ticketId: t.id, email: em }));
});

test('admin activity log: everything across tickets, newest first, with filters; admins only', () => {
  const { hd, g, t } = setup();
  g.users.splice(0, g.users.length);
  g.users.push({ id: 'u96', displayName: 'Noa Katz', surname: 'Katz', userPrincipalName: 'noa.katz@beth-tikvah.org', accountEnabled: true, otherMails: [] });
  hd.api('entraLink', { ticketId: t.id, userId: 'u96' });
  hd.api('entraResetPassword', { ticketId: t.id, email: 'noa.katz@beth-tikvah.org' });
  assert.throws(() => hd.api('activityLog', {}), /permission|admin|not allowed|Only/i);
  hd.as(ADMIN);
  const all = hd.api('activityLog', {});
  assert.ok(all.total >= 3);
  assert.ok(['ms_password_reset', 'password_link'].includes(all.items[0].type), 'newest first');
  assert.equal(all.items[0].ticketId, t.id);
  assert.ok(all.items[0].ticketRef);
  const acc = hd.api('activityLog', { kind: 'accounts' });
  assert.deepEqual(acc.items.map((x) => x.type).sort(), ['ms_account_linked', 'ms_password_reset', 'password_link']);
  assert.equal(acc.items[acc.items.length - 1].type, 'ms_account_linked');
  assert.ok(hd.api('activityLog', { kind: 'tickets' }).items.every((x) => !/^ms_/.test(x.type)));
  assert.equal(hd.api('activityLog', { actor: AGENT, kind: 'accounts' }).total, 3);
  assert.ok(hd.api('activityLog', { q: 'noa.katz@' }).total >= 2);
  assert.equal(hd.api('activityLog', { from: '2099-01-01' }).total, 0);
  assert.ok(all.actors.some((a) => a.email === AGENT));
  assert.equal(hd.api('activityLog', { limit: 1, offset: 1 }).items.length, 1);
  // nothing secret in the log
  assert.ok(!JSON.stringify(all).includes(g.pushed || 'no-password-was-pushed'));
});

test('sign out everywhere: Microsoft sessions and Google cookies, with the reset safeguard', () => {
  const { hd, g, t } = setup();
  g.users.splice(0, g.users.length);
  g.users.push(
    { id: 'u91', displayName: 'Noa Katz', surname: 'Katz', userPrincipalName: 'noa.katz@beth-tikvah.org', accountEnabled: true, otherMails: [] },
    { id: 'uadmin', displayName: 'Boss Katz', surname: 'Katz', userPrincipalName: 'boss@beth-tikvah.org', accountEnabled: true, otherMails: [] }
  );
  const gusers = {
    'noa.katz@beth-tikvah.org': { primaryEmail: 'noa.katz@beth-tikvah.org', name: { fullName: 'Noa Katz', familyName: 'Katz' } },
    'boss@beth-tikvah.org': { primaryEmail: 'boss@beth-tikvah.org', name: { fullName: 'Boss Katz', familyName: 'Katz' } },
    'gadmin@beth-tikvah.org': { primaryEmail: 'gadmin@beth-tikvah.org', name: { fullName: 'G Admin', familyName: 'Admin' }, isAdmin: true },
    'gonly@beth-tikvah.org': { primaryEmail: 'gonly@beth-tikvah.org', name: { fullName: 'G Only', familyName: 'Only' } },
    'deleg@beth-tikvah.org': { primaryEmail: 'deleg@beth-tikvah.org', name: { fullName: 'Del Egated', familyName: 'Egated' }, isDelegatedAdmin: true },
  };
  const signedOut = [];
  let canSignOut = false;
  hd.ctx.AdminDirectory = {
    Users: {
      list: () => ({ users: Object.values(gusers) }),
      get: (e) => {
        if (!gusers[e]) throw new Error('Resource Not Found: userKey');
        return gusers[e];
      },
      signOut: (e) => {
        if (!canSignOut) throw new Error('API call to directory.users.signOut failed with error: User does not have credentials to perform this operation');
        signedOut.push(e);
      },
    },
    RoleAssignments: { list: () => ({ items: [{ roleId: 'r1', scopeType: 'ORG_UNIT', orgUnitId: 'ou123' }] }) },
    Roles: { list: () => ({ items: [{ roleId: 'r1', roleName: 'Help desk', rolePrivileges: [{ privilegeName: 'USERS_RETRIEVE' }, { privilegeName: 'USERS_UPDATE' }] }] }) },
  };
  hd.g('Entra._gaAvail = null');
  const revoked = () => g.calls.filter((c) => /revokeSignInSessions/.test(c));

  // Google privilege missing: Microsoft still happens, and the Google problem is explained
  const r1 = hd.api('entraSignOut', { ticketId: t.id, email: 'noa.katz@beth-tikvah.org', microsoft: true, google: true });
  assert.equal(r1.microsoft, true);
  assert.equal(r1.google, false);
  assert.match(r1.errors[0], /won’t let helpdesk@ sign noa\.katz@beth-tikvah\.org out \(.*does not have credentials/);
  assert.match(r1.errors[0], /role “Help desk” for ONE organizational unit only/);
  assert.match(r1.errors[0], /security privileges in it: none — tick Users → User Security Management/);
  assert.equal(revoked().length, 1);
  assert.match(revoked()[0], /u91/);

  canSignOut = true;
  const r2 = hd.api('entraSignOut', { ticketId: t.id, email: 'noa.katz@beth-tikvah.org', microsoft: true, google: true });
  assert.equal(JSON.stringify([r2.microsoft, r2.google, r2.errors]), JSON.stringify([true, true, []]));
  assert.equal(JSON.stringify(signedOut), JSON.stringify(['noa.katz@beth-tikvah.org']));
  // Google-only person
  assert.equal(hd.api('entraSignOut', { ticketId: t.id, email: 'gonly@beth-tikvah.org', google: true }).google, true);
  const ev = hd.api('getTicket', { id: t.id }).events.filter((e) => e.type === 'account_signed_out');
  assert.equal(ev.length, 3);

  // safeguard: checked before anything is changed, on either side
  const before = revoked().length;
  assert.throws(() => hd.api('entraSignOut', { ticketId: t.id, email: 'boss@beth-tikvah.org', microsoft: true, google: true }), /won’t sign out .* Global Administrator/);
  assert.throws(() => hd.api('entraSignOut', { ticketId: t.id, email: 'boss@beth-tikvah.org', google: true }), /won’t sign out .* Global Administrator/);
  assert.throws(() => hd.api('entraSignOut', { ticketId: t.id, email: 'gadmin@beth-tikvah.org', google: true }), /Google super admin account/);
  assert.equal(revoked().length, before);
  assert.equal(signedOut.length, 2);
  // a delegated (custom-role) Google admin isn't a super admin, so it can be signed out
  assert.equal(hd.api('entraSignOut', { ticketId: t.id, email: 'deleg@beth-tikvah.org', google: true }).google, true);
  assert.throws(() => hd.api('entraSignOut', { ticketId: t.id, email: 'noa.katz@beth-tikvah.org' }), /Microsoft, Google or both/);
  // requesters can't
  hd.as(VP);
  assert.throws(() => hd.api('entraSignOut', { ticketId: t.id, email: 'noa.katz@beth-tikvah.org', microsoft: true }));
});

test('Accounts page: search people across Microsoft and Google, see one person, act without a ticket (logged)', () => {
  const { hd, g, t } = setup();
  g.users.splice(0, g.users.length);
  g.users.push(
    { id: 'u91', displayName: 'Noa Katz', surname: 'Katz', userPrincipalName: 'noa.katz@beth-tikvah.org', accountEnabled: false, jobTitle: 'Teacher', otherMails: [] },
    { id: 'uadmin', displayName: 'Boss Katz', surname: 'Katz', userPrincipalName: 'boss@beth-tikvah.org', accountEnabled: true, otherMails: [] }
  );
  const gusers = {
    'noa.katz@beth-tikvah.org': { primaryEmail: 'noa.katz@beth-tikvah.org', name: { fullName: 'Noa Katz', familyName: 'Katz' }, suspended: true, orgUnitPath: '/Staff' },
    'gonly.katz@beth-tikvah.org': { primaryEmail: 'gonly.katz@beth-tikvah.org', name: { fullName: 'Gil Katz', familyName: 'Katz' } },
  };
  const signedOut = [];
  hd.ctx.AdminDirectory = {
    Users: {
      list: (o) => ({ users: Object.values(gusers).filter((u) => !o.query || JSON.stringify(u).toLowerCase().includes(String(o.query).replace(/^email:|'/g, '').toLowerCase())) }),
      get: (e) => {
        if (!gusers[e]) throw new Error('Resource Not Found: userKey');
        return gusers[e];
      },
      update: (b, e) => Object.assign(gusers[e], b),
      signOut: (e) => signedOut.push(e),
    },
  };
  hd.g('Entra._gaAvail = null');

  const s = hd.api('accountSearch', { q: 'Katz' });
  const emails = s.items.map((x) => x.email);
  assert.ok(emails.includes('noa.katz@beth-tikvah.org') && emails.includes('gonly.katz@beth-tikvah.org'), JSON.stringify(emails));
  const noa = s.items.find((x) => x.email === 'noa.katz@beth-tikvah.org');
  assert.equal(noa.microsoft.enabled, false);
  assert.equal(noa.google.suspended, true);
  assert.throws(() => hd.api('accountSearch', { q: 'K' }), /at least 2/);

  const p = hd.api('accountPerson', { email: 'noa.katz@beth-tikvah.org' });
  assert.equal(p.name, 'Noa Katz');
  assert.equal(p.microsoft.enabled, false);
  assert.equal(p.google.suspended, true);
  assert.equal(p.protected, false);
  assert.equal(hd.api('accountPerson', { email: 'boss@beth-tikvah.org' }).protected, true);
  assert.equal(hd.api('accountPerson', { email: 'gonly.katz@beth-tikvah.org' }).microsoft.missing, true);

  // act without a ticket: still recorded, shows in the Activity log and the person's history
  hd.api('entraReactivate', { email: 'noa.katz@beth-tikvah.org', microsoft: true, google: true });
  hd.api('entraSignOut', { email: 'noa.katz@beth-tikvah.org', microsoft: true, google: true });
  assert.equal(JSON.stringify(signedOut), JSON.stringify(['noa.katz@beth-tikvah.org']));
  const h = hd.api('accountPerson', { email: 'noa.katz@beth-tikvah.org' }).history;
  assert.equal(JSON.stringify(h.map((e) => [e.type, e.ticketId])), JSON.stringify([['account_signed_out', null], ['account_reactivated', null]]));
  hd.as(ADMIN);
  const log = hd.api('activityLog', { kind: 'accounts' });
  assert.ok(log.items.some((e) => e.type === 'account_signed_out' && !e.ticketId));
  assert.equal(hd.api('getTicket', { id: t.id }).events.filter((e) => /^account_/.test(e.type)).length, 0, 'not put on an unrelated ticket');

  // requesters can't use it
  hd.as(VP);
  assert.throws(() => hd.api('accountSearch', { q: 'Katz' }));
  assert.throws(() => hd.api('accountPerson', { email: 'noa.katz@beth-tikvah.org' }));
});

test('SSO apps (Amazon Business): give and remove access through the Entra group, provision on demand, safeguard, settings', () => {
  const { hd, g, t } = setup();
  g.users.push({ id: 'u91', displayName: 'Noa Katz', userPrincipalName: 'noa.k@beth-tikvah.org', mail: 'noa.k@beth-tikvah.org', accountEnabled: true });
  g.users.push({ id: 'uadmin', displayName: 'Boss', userPrincipalName: 'boss@beth-tikvah.org', mail: 'boss@beth-tikvah.org', accountEnabled: true });
  hd.as(ADMIN);
  assert.throws(() => hd.api('saveSettings', { msApps: 'Amazon Business | not-a-guid' }), /Name \| group object ID/);
  assert.throws(() => hd.api('saveSettings', { msApps: 'A | ' + AMZ_G + '\na | ' + AMZ_G }), /same name/);
  hd.api('saveSettings', { msApps: 'Amazon Business | ' + AMZ_G.toUpperCase() + ' | ' + AMZ_SP + '\nZoom | ' + G });
  assert.equal(JSON.stringify(hd.api('getSettings').msApps), JSON.stringify([{ name: 'Amazon Business', groupId: AMZ_G, appId: AMZ_SP }, { name: 'Zoom', groupId: G.toLowerCase(), appId: '' }]));
  hd.as(AGENT);
  assert.equal(JSON.stringify(hd.api('bootstrap', {}).entra.apps), JSON.stringify(['Amazon Business', 'Zoom']));

  let a = hd.api('entraAppAccess', { email: 'noa.k@beth-tikvah.org' });
  assert.equal(JSON.stringify(a.apps.map((x) => [x.name, x.hasAccess, x.instant])), JSON.stringify([['Amazon Business', false, true], ['Zoom', false, false]]));

  // give access: added to the group, then provisioned on demand (retried while Entra catches up)
  const before = g.onDemand.length;
  const out = hd.api('entraSetAppAccess', { ticketId: t.id, email: 'noa.k@beth-tikvah.org', app: 'amazon business' });
  assert.equal(JSON.stringify(g.groupMembers[AMZ_G]), JSON.stringify(['u91']));
  assert.ok(g.onDemand.length > before);
  assert.equal(g.onDemand[g.onDemand.length - 1].parameters[0].subjects[0].objectId, 'u91');
  assert.equal(out.provisioned, true);
  assert.match(out.message, /Amazon Business/);
  assert.equal(hd.api('entraAppAccess', { email: 'noa.k@beth-tikvah.org' }).apps[0].hasAccess, true);
  // again: already in the group is fine
  hd.api('entraSetAppAccess', { email: 'noa.k@beth-tikvah.org', app: 'Amazon Business' });
  // remove
  const r = hd.api('entraSetAppAccess', { email: 'noa.k@beth-tikvah.org', app: 'Amazon Business', remove: true });
  assert.equal(g.groupMembers[AMZ_G].length, 0);
  assert.equal(r.app, 'Amazon Business');
  const ev = hd.api('getTicket', { id: t.id }).events.filter((e) => /^account_app_/.test(e.type));
  assert.equal(ev.length, 1, 'the ticket action is on the ticket');
  hd.as(ADMIN);
  const log = hd.api('activityLog', { kind: 'accounts' }).items.filter((e) => /^account_app_/.test(e.type));
  assert.equal(JSON.stringify(log.map((e) => e.type)), JSON.stringify(['account_app_removed', 'account_app_added', 'account_app_added']));
  hd.as(AGENT);

  // an app without provisioning in Entra: just the group, with a note
  g.amzNoProvisioning = true;
  hd.as(ADMIN);
  hd.api('saveSettings', { msApps: 'Amazon Business | ' + AMZ_G + ' | ' + AMZ_SP });
  hd.as(AGENT);
  const np = hd.api('entraSetAppAccess', { email: 'noa.k@beth-tikvah.org', app: 'Amazon Business' });
  assert.match(np.message, /no automatic provisioning.*first sign in/);

  // safeguard and unknown apps
  assert.throws(() => hd.api('entraSetAppAccess', { email: 'boss@beth-tikvah.org', app: 'Amazon Business' }), /won’t give Amazon Business access .* Global Administrator/);
  assert.throws(() => hd.api('entraSetAppAccess', { email: 'noa.k@beth-tikvah.org', app: 'Slack' }), /No app called/);
  hd.as(VP);
  assert.throws(() => hd.api('entraSetAppAccess', { email: 'noa.k@beth-tikvah.org', app: 'Amazon Business' }));
});
