import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk } from './fakes.mjs';

const MAILBOX = 'helpdesk@beth-tikvah.org';
const ADMIN = 'max.thalhammer@beth-tikvah.org';
const AGENT = 'david.levi@beth-tikvah.org';
const VP = 'vp@beth-tikvah.org';
const G = '11111111-2222-3333-4444-555555555555';
const SP = '99999999-8888-7777-6666-555555555555';
const isoIn = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

/** A small fake of Microsoft sign-in, Graph and Password Pusher. */
function setup({ configure = true } = {}) {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.ctx.Utilities.sleep = () => {};
  const g = { users: [{ id: 'u0', userPrincipalName: 'noa.katz@beth-tikvah.org', mail: 'noa.katz@beth-tikvah.org' }], deleted: ['noa.katz2@beth-tikvah.org'], members: [], calls: [], onDemand: [], posted: [] };
  const res = (code, body) => ({ getResponseCode: () => code, getHeaders: () => ({}), getContentText: () => (body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body)) });
  hd.ctx.UrlFetchApp = {
    fetch(url, opts) {
      const method = String(opts.method || 'get').toLowerCase();
      g.calls.push(method + ' ' + url);
      if (/login\.microsoftonline\.com/.test(url)) return opts.payload.client_secret === 's3cret' ? res(200, { access_token: 'tok', expires_in: 3600 }) : res(401, { error: 'invalid_client', error_description: 'AADSTS7000215: Invalid client secret provided.' });
      if (/pwpush/.test(url)) {
        g.pushed = JSON.parse(opts.payload).push.payload;
        return res(201, { html_url: 'https://pwpush.com/p/xyz' });
      }
      assert.equal(opts.headers.Authorization, 'Bearer tok');
      const path = decodeURIComponent(url.replace('https://graph.microsoft.com/v1.0', ''));
      const body = opts.payload ? JSON.parse(opts.payload) : null;
      let m;
      if ((m = path.match(/^\/users\?.*startswith\((userPrincipalName|mail),'([^']+)'\)/))) return res(200, { value: g.users.filter((u) => String(u[m[1]] || '').startsWith(m[2])) });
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
  assert.deepEqual({ ...who }, { found: true, displayName: 'Sarah Gold', upn: 'sarah.gold@beth-tikvah.org', jobTitle: '', enabled: true, synced: false });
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
  assert.throws(() => hd.api('entraResetPassword', { email: 'it.admin@beth-tikvah.org' }), /Admin accounts can only be reset in Entra/);
  assert.throws(() => hd.api('entraResetPassword', { email: 'old.ad@beth-tikvah.org' }), /on-premises/);
  assert.throws(() => hd.api('entraResetPassword', { email: 'nobody@beth-tikvah.org' }), /No Microsoft account/);
  // requesters can't
  hd.as(VP);
  assert.throws(() => hd.api('entraResetPassword', { email: 'sarah.gold@beth-tikvah.org' }), /agents/);
});
