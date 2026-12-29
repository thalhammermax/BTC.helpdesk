// Local preview: serves the HtmlService page with a google.script.run shim backed by the real
// server code running on the in-memory fakes. Usage: node test/dev-server.mjs [port]
// Open http://localhost:8787/?as=agent1@beth-tikvah.org (any email; the "as" param picks the user).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { loadHelpdesk } from './fakes.mjs';

const SRC = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src');
const port = Number(process.argv[2] || 8787);
const MAILBOX = 'helpdesk@beth-tikvah.org';
// SCRIPT_ACCOUNT=apps@beth-tikvah.org previews a script running in a shared apps account
const ACCOUNT = process.env.SCRIPT_ACCOUNT || MAILBOX;
const hd = loadHelpdesk({ mailbox: ACCOUNT, user: ACCOUNT });
hd.ctx.setup();
// Pretend Password Pusher and Microsoft (sign-in + Graph), so those dialogs can be tried offline.
const msUsers = [{ id: 'u0', userPrincipalName: 'noa.katz@beth-tikvah.org' }];
const ok = (code, body) => ({ getResponseCode: () => code, getHeaders: () => ({}), getContentText: () => (body == null ? '' : JSON.stringify(body)) });
hd.ctx.Utilities.sleep = (ms) => { const end = Date.now() + Math.min(ms, 800); while (Date.now() < end); };
// Pretend Google Workspace directory (People API).
const gDir = [{ name: 'Noa Katz', email: 'nkatz@beth-tikvah.org' }, { name: 'Ari Katz', email: 'ari.katz@beth-tikvah.org' }];
hd.ctx.People = { People: { searchDirectoryPeople: (o) => {
  const q = String(o.query).toLowerCase();
  const hit = gDir.filter((p) => p.email === q || q.split(' ').every((w) => p.name.toLowerCase().includes(w)));
  return { people: hit.map((p) => ({ names: [{ displayName: p.name }], emailAddresses: [{ value: p.email, metadata: { primary: true } }] })) };
} } };
// Pretend Google Admin (helpdesk@ has its limited role): Ari and nkatz are suspended.
const gAdm = { 'ari.katz@beth-tikvah.org': { primaryEmail: 'ari.katz@beth-tikvah.org', name: { fullName: 'Ari Katz', familyName: 'Katz' }, suspended: true }, 'nkatz@beth-tikvah.org': { primaryEmail: 'nkatz@beth-tikvah.org', name: { fullName: 'Noa Katz', familyName: 'Katz' }, suspended: true } };
hd.ctx.AdminDirectory = { Users: {
  list: (o) => ({ users: Object.values(gAdm).filter((u) => !/familyName/.test(o.query || '') || String(o.query).includes(u.name.familyName)) }),
  get: (e) => { if (!gAdm[e]) throw new Error('Resource Not Found: userKey'); return gAdm[e]; },
  update: (b, e) => Object.assign(gAdm[e], b),
  signOut: (e) => { if (!gAdm[e]) throw new Error('Resource Not Found: userKey'); },
}, Groups: { list: (o) => ({ groups: Object.keys(gGroups).filter((k) => !o.userKey || gGroups[k].includes(o.userKey)).map((k) => ({ email: k, name: k.split('@')[0].replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) })) }) },
  Members: { insert: (m, g) => gGroups[g].push(m.email), remove: (g, m) => (gGroups[g] = gGroups[g].filter((x) => x !== m)) },
  Orgunits: { list: () => ({ organizationUnits: ['/Staff', '/Board', '/Volunteers', '/Admins'].map((p) => ({ orgUnitPath: p })) }) },
};
gAdm['ari.katz@beth-tikvah.org'].orgUnitPath = '/Board';
const gGroups = { 'board@beth-tikvah.org': ['ari.katz@beth-tikvah.org'], 'all-staff@beth-tikvah.org': ['ari.katz@beth-tikvah.org'], 'religious-school@beth-tikvah.org': [], 'admins@beth-tikvah.org': [] };
const appMembers = new Set();
hd.ctx.UrlFetchApp = {
  fetch: (url, opts) => {
    const path = decodeURIComponent(String(url).replace('https://graph.microsoft.com/v1.0', ''));
    const method = String((opts && opts.method) || 'get').toLowerCase();
    let m;
    if (/login\.microsoftonline/.test(url)) return ok(200, { access_token: 'tok', expires_in: 3600 });
    if (/^\/roleManagement\/|transitiveMemberOf/.test(path)) return ok(200, { value: [] });
    if (/checkMemberGroups$/.test(path)) return ok(200, { value: JSON.parse(opts.payload).groupIds.filter((gid) => appMembers.has(gid)) });
    if (method === 'delete' && /\/members\/[^/]+\/\$ref$/.test(path)) { appMembers.delete(path.split('/')[2]); return ok(204, null); }
    if (method === 'post' && /\/members\/\$ref$/.test(path)) { appMembers.add(path.split('/')[2]); return ok(204, null); }
    const dir = [
            { id: 'd2', displayName: 'Ari Katz', surname: 'Katz', userPrincipalName: 'ari.katz@beth-tikvah.org', jobTitle: 'Board member', accountEnabled: true, createdDateTime: '2021-02-01T12:00:00Z' },
    ];
    if (/\$search=/.test(path)) { const w = [...path.matchAll(/"displayName:([^"]+)"/g)].map((x) => x[1].toLowerCase()); return ok(200, { value: dir.filter((u) => w.every((x) => u.displayName.toLowerCase().includes(x))) }); }
    if (/otherMails\/any/.test(path)) return ok(200, { value: [] });
    if ((m = path.match(/surname eq '([^']+)'/))) return ok(200, { value: dir.filter((u) => u.surname === m[1]) });
    if ((m = path.match(/^\/users\/(d\d)\?/))) return ok(200, dir.find((u) => u.id === m[1]));
    if (/members\/\$ref$/.test(path)) return ok(204, null);
    if (/givenName/.test(path) && (m = path.match(/startswith\(userPrincipalName,'([^']+)'\)/))) return ok(200, { value: dir.filter((u) => u.userPrincipalName.startsWith(m[1])) });
    if ((m = path.match(/startswith\((userPrincipalName|mail),'([^']+)'\)/))) return ok(200, { value: msUsers.filter((u) => u.userPrincipalName.startsWith(m[2])) });
    if ((m = path.match(/^\/users\/([^/?]+@[^/?]+)\?/))) return /^(nobody|nkatz)/.test(m[1]) ? ok(404, { error: { message: 'not found' } }) : ok(200, { id: 'ux', userPrincipalName: m[1], displayName: m[1].split('@')[0].replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()), accountEnabled: true });
    if (method === 'patch' || /revokeSignInSessions$/.test(path)) return ok(204, null);
    if (/\/authentication\/methods$/.test(path)) return ok(200, { value: [
      { '@odata.type': '#microsoft.graph.passwordAuthenticationMethod', id: 'pw' },
      { '@odata.type': '#microsoft.graph.microsoftAuthenticatorAuthenticationMethod', id: 'ma1', displayName: 'iPhone 15' },
      { '@odata.type': '#microsoft.graph.phoneAuthenticationMethod', id: 'ph1', phoneType: 'mobile', phoneNumber: '+1 416 555 0123' },
    ] });
    if (method === 'delete') return ok(204, null);
    if (/temporaryAccessPassMethods$/.test(path)) { const b = JSON.parse(opts.payload); return ok(201, { temporaryAccessPass: 'TAP-preview', lifetimeInMinutes: b.lifetimeInMinutes, isUsableOnce: b.isUsableOnce }); }
    if (method === 'post' && path === '/users') { const b = JSON.parse(opts.payload); msUsers.push({ id: 'u' + msUsers.length, userPrincipalName: b.userPrincipalName }); return ok(201, { id: 'u' + (msUsers.length - 1) }); }
    if (/\/members\/\$ref$/.test(path)) return ok(204, null);
    if (/^\/groups\//.test(path)) return ok(200, { displayName: 'Google Workspace users' });
    if (/synchronization\/jobs$/.test(path)) return ok(200, { value: [{ id: 'gsuite.1', templateId: 'gsuite', schedule: { state: 'Active' } }] });
    if (/\/schema$/.test(path)) return ok(200, { synchronizationRules: [{ id: 'r1', sourceDirectoryName: 'Azure Active Directory', objectMappings: [{ sourceObjectName: 'User' }] }] });
    if (/provisionOnDemand$/.test(path)) return ok(200, { value: JSON.stringify([{ provisioningSteps: [{ name: 'EntryExport', status: 'Success', description: 'User was created in Google Workspace' }] }]) });
    if (/graph\.microsoft/.test(url)) return ok(404, { error: { message: 'no route ' + path } });
    const tok = Math.random().toString(36).slice(2, 12);
    return { getResponseCode: () => 201, getContentText: () => JSON.stringify({ url_token: tok, html_url: 'https://pwpush.com/p/' + tok }) };
  },
};

// sample data
hd.as('max.thalhammer@beth-tikvah.org');
if (process.env.ENTRA) hd.api('saveSettings', { msEnabled: true, msTenantId: '00000000-0000-0000-0000-000000000001', msClientId: '00000000-0000-0000-0000-000000000002', msClientSecret: 'preview', msDomain: 'beth-tikvah.org', msGroupId: '00000000-0000-0000-0000-000000000003', msGoogleAppId: '00000000-0000-0000-0000-000000000004', msApps: 'Amazon Business | 00000000-0000-0000-0000-000000000005 | 00000000-0000-0000-0000-000000000006' });
const team = hd.api('listTeams')[0];
hd.api('saveUser', { email: 'rachel.cohen@beth-tikvah.org', name: 'Rachel Cohen', role: 'AGENT' });
hd.api('saveUser', { email: 'david.levi@beth-tikvah.org', name: 'David Levi', role: 'AGENT' });
hd.api('saveTeam', { id: team.id, name: 'IT Support', strategy: 'ROUND_ROBIN', members: ['rachel.cohen@beth-tikvah.org', 'david.levi@beth-tikvah.org'] });
const mails = [
  ['Sarah Gold <sarah.gold@beth-tikvah.org>', 'Front office printer keeps jamming', 'The Ricoh by the front desk jams on every second page. I tried reloading the paper.'],
  ['Office <office@beth-tikvah.org>', 'Locked out of my email - URGENT', 'I typed my password wrong too many times and now Gmail says my account is locked. I need to send the bulletin today.'],
  ['Josh Klein <josh.klein@beth-tikvah.org>', 'Wi-Fi in the social hall', 'Guests at the kiddush could not connect to the guest wifi on Saturday.'],
  ['Rabbi Stern <rabbi@beth-tikvah.org>', 'New laptop for the education director', 'Our new education director starts January 4. Can we get a laptop set up?'],
  ['Sarah Gold <sarah.gold@beth-tikvah.org>', 'Phone extension 204 has no dial tone', 'Since this morning the handset in room 204 is dead.'],
];
// Real pictures (if present) so the image viewer can be tried in the preview.
const photo = (f) => (fs.existsSync(f) ? [...fs.readFileSync(f)] : [...Buffer.from('JPEG')]);
const SAMPLE_PHOTOS = (process.env.SAMPLE_PHOTOS || '').split(',').filter(Boolean).map((f, i) => ({ filename: 'jam-photo-' + (i + 1) + '.jpg', mimeType: 'image/jpeg', content: photo(f) }));
if (!SAMPLE_PHOTOS.length) SAMPLE_PHOTOS.push({ filename: 'jam-photo.jpg', mimeType: 'image/jpeg', content: 'JPEG' });
for (const [from, subject, text] of mails) hd.gmail.deliver({ from, to: MAILBOX, subject, text, attachments: subject.includes('printer') ? SAMPLE_PHOTOS : [] });
hd.ctx.processInbox();
hd.as('rachel.cohen@beth-tikvah.org');
hd.api('reply', { ticketId: 1, body: 'Thanks Sarah — can you check whether tray 2 has the right paper size (Letter)? I will stop by this afternoon otherwise.' });
hd.api('reply', { ticketId: 1, body: 'Fuser looked worn last time too; may need a service call.', internal: true });
hd.as('sarah.gold@beth-tikvah.org');
hd.api('reply', { ticketId: 1, body: 'Tray 2 is Letter. Still jamming.' });
hd.as('david.levi@beth-tikvah.org');
hd.api('updateTicket', { id: 3, patch: { status: 'RESOLVED' } });

const page = (params) => {
  let html = fs.readFileSync(path.join(SRC, 'Index.html'), 'utf8');
  const shim = `<script>
  (function(){
    const as = new URLSearchParams(location.search).get('as') || '';
    function runner(ok, err) {
      return new Proxy({}, { get(_, name) {
        if (name === 'withSuccessHandler') return (f) => runner(f, err);
        if (name === 'withFailureHandler') return (f) => runner(ok, f);
        return (...args) => fetch('/api?as=' + encodeURIComponent(as), { method: 'POST', body: JSON.stringify({ fn: name, args }) })
          .then(async (r) => { const b = await r.json(); if (r.ok) ok && ok(b); else err && err(new Error(b.message)); });
      }});
    }
    let handler = null;
    window.google = { script: {
      run: runner(null, null),
      history: {
        push(state, params) { const q = new URLSearchParams(params); if (as) q.set('as', as); history.pushState(state, '', '?' + q); },
        replace(state, params) { const q = new URLSearchParams(params); if (as) q.set('as', as); history.replaceState(state, '', '?' + q); },
        setChangeHandler(f) { handler = f; },
      },
      url: { getLocation(cb) { cb({ parameter: Object.fromEntries(new URLSearchParams(location.search)) }); } },
    }};
    window.addEventListener('popstate', (e) => handler && handler({ state: e.state, location: { parameter: Object.fromEntries(new URLSearchParams(location.search)) } }));
  })();
  </script>`;
  const initial = { ...params };
  delete initial.as;
  if (initial.t) initial.t = hd.g('Links.verify')(initial.t) ? initial.t : 'invalid'; // as doGet does
  return html
    .replace("<?!= include('Styles') ?>", () => fs.readFileSync(path.join(SRC, 'Styles.html'), 'utf8'))
    .replace("<?!= include('App') ?>", () => shim + fs.readFileSync(path.join(SRC, 'App.html'), 'utf8'))
    .replace('<?!= initial ?>', () => JSON.stringify(initial))
    // Apps Script adds this via HtmlOutput.addMetaTag (see doGet)
    .replace('<meta charset="utf-8" />', '<meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">');
};

http
  .createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/api') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const { fn, args } = JSON.parse(body);
        try {
          hd.as(url.searchParams.get('as') || '');
          let out;
          if (fn === 'apiCall') out = hd.api(args[0], args[1]);
          else if (fn === 'linkCall') out = JSON.parse(JSON.stringify(hd.ctx.linkCall(args[0], args[1], args[2])));
          else throw new Error('Only apiCall and linkCall are exposed');
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
        } catch (e) {
          res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ message: e.message }));
        }
      });
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(Object.fromEntries(url.searchParams)));
  })
  .listen(port, () => console.log('Ticket link for #1: http://localhost:' + port + '/?t=' + hd.g('Links.token')(1)) || console.log('Help desk preview on http://localhost:' + port + '/?as=rachel.cohen@beth-tikvah.org'));
