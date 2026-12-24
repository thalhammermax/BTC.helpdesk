import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk } from './fakes.mjs';

const MAILBOX = 'helpdesk@beth-tikvah.org';
const ADMIN = 'max.thalhammer@beth-tikvah.org';
const AGENT = 'david.levi@beth-tikvah.org';
const ANA = 'ana@beth-tikvah.org';

function setup() {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.as(ADMIN);
  hd.api('saveUser', { email: AGENT, role: 'AGENT' });
  const calls = [];
  let reply = (req) => ({ code: 201, body: { url_token: 'abc123', html_url: 'https://pwpush.com/p/abc123', expire_after_days: req.push.expire_after_days } });
  hd.ctx.UrlFetchApp = {
    fetch(url, opts) {
      const req = JSON.parse(opts.payload);
      calls.push({ url, opts, req });
      const r = reply(req);
      return { getResponseCode: () => r.code, getHeaders: () => r.headers || {}, getContentText: () => (typeof r.body === 'string' ? r.body : JSON.stringify(r.body)) };
    },
  };
  return { hd, calls, setReply: (f) => (reply = f) };
}

test('agents push a password and get an expiring link; the password is never stored', () => {
  const { hd, calls } = setup();
  hd.as(ANA);
  const t = hd.api('createTicket', { subject: 'Locked out of Wi-Fi', description: 'need the guest password' });
  hd.as(AGENT);
  const out = hd.api('pushPassword', { ticketId: t.id, payload: 'Tr0ub4dor&3', views: 2, days: 1 });
  assert.equal(out.url, 'https://pwpush.com/p/abc123/r', 'click-to-reveal link by default');
  assert.equal(calls[0].url, 'https://pwpush.com/api/v2/pushes');
  assert.deepEqual(calls[0].req.push, { kind: 'text', payload: 'Tr0ub4dor&3', expire_after_days: 1, expire_after_views: 2, deletable_by_viewer: true, retrieval_step: true });
  assert.equal(calls[0].opts.headers.Authorization, undefined, 'anonymous without a token');
  // logged without the secret
  const tk = hd.api('getTicket', { id: t.id });
  const ev = tk.events.find((e) => e.type === 'password_link');
  assert.deepEqual({ ...ev.data }, { days: 1, views: 2, passphrase: false });
  hd.as(ADMIN);
  const everything = JSON.stringify([tk, hd.api('mailLog', {}), hd.api('getTicket', { id: t.id })]);
  assert.ok(!everything.includes('Tr0ub4dor'), 'not in the ticket, events or mail log');
  hd.as(AGENT);
  // limits clamp; no reveal step if unticked
  hd.api('pushPassword', { payload: 'x', views: 500, days: 0, clickToReveal: false, passphrase: 'blue' });
  assert.equal(calls[1].req.push.expire_after_views, 100);
  assert.equal(calls[1].req.push.expire_after_days, 2);
  assert.equal(calls[1].req.push.retrieval_step, false);
  assert.equal(calls[1].req.push.passphrase, 'blue');
  // requesters can't use it
  hd.as(ANA);
  assert.throws(() => hd.api('pushPassword', { payload: 'x' }), /permission|staff|not allowed|agents/i);
});

test('token, custom address, errors and switching it off', () => {
  const { hd, calls, setReply } = setup();
  hd.as(ADMIN);
  hd.api('saveSettings', { pwpushToken: 'tok-123', pwpushUrl: 'https://pw.beth-tikvah.org/', pwpushDays: 5, pwpushViews: 4 });
  const s = hd.api('getSettings');
  assert.equal(s.pwpushTokenSet, true);
  assert.equal(s.pwpushToken, undefined);
  assert.ok(!JSON.stringify(s).includes('tok-123'), 'token never sent to the browser');
  assert.equal(hd.api('bootstrap').pwpush.url, 'https://pw.beth-tikvah.org');
  const t = hd.api('createTicket', { subject: 'x', description: 'y', requesterEmail: ANA });
  hd.api('pushPassword', { ticketId: t.id, payload: 'secret' });
  assert.equal(calls[0].url, 'https://pw.beth-tikvah.org/api/v2/pushes');
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer tok-123');
  assert.equal(calls[0].req.push.expire_after_days, 5);
  assert.equal(calls[0].req.push.expire_after_views, 4);
  assert.match(calls[0].req.push.note, /^BTC-26-001 · /);

  setReply(() => ({ code: 401, body: '' }));
  assert.throws(() => hd.api('pushPassword', { payload: 'secret' }), /rejected the API token/);
  setReply(() => ({ code: 422, body: { payload: ["can't be blank"] } }));
  assert.throws(() => hd.api('pushPassword', { payload: 'secret' }), /did not create the link: payload can't be blank/);
  assert.throws(() => hd.api('pushPassword', { payload: '  ' }), /Enter the password/);
  assert.throws(() => hd.api('saveSettings', { pwpushUrl: 'http://insecure.example' }), /https/);

  hd.api('saveSettings', { pwpushToken: '' });
  assert.equal(hd.api('getSettings').pwpushTokenSet, false);
  hd.api('saveSettings', { pwpushEnabled: false });
  assert.equal(hd.api('bootstrap').pwpush.enabled, false);
  assert.throws(() => hd.api('pushPassword', { payload: 'secret' }), /turned off/);
});

test('follows a redirect to another https server, keeping the POST, and remembers it', () => {
  const { hd, calls, setReply } = setup();
  setReply(() => (calls.at(-1).url.startsWith('https://pwpush.com/')
    ? { code: 301, headers: { Location: 'https://us.pwpush.com/api/v2/pushes' }, body: '' }
    : { code: 201, body: { url_token: 'zz9', html_url: 'https://us.pwpush.com/p/zz9' } }));
  hd.as(AGENT);
  const out = hd.api('pushPassword', { payload: 'hunter2' });
  assert.equal(out.url, 'https://us.pwpush.com/p/zz9/r');
  assert.deepEqual(calls.map((c) => c.url), ['https://pwpush.com/api/v2/pushes', 'https://us.pwpush.com/api/v2/pushes']);
  assert.equal(calls[1].req.push.payload, 'hunter2', 'password resent to the new server');
  hd.api('pushPassword', { payload: 'again' });
  assert.equal(calls[2].url, 'https://us.pwpush.com/api/v2/pushes', 'goes straight there next time');
  // a redirect that only names the server keeps the API path; non-https is refused
  const b = setup();
  b.setReply(() => (b.calls.length === 1 ? { code: 308, headers: { location: 'https://eu.pwpush.com/' }, body: '' } : { code: 201, body: { url_token: 'q', html_url: 'https://eu.pwpush.com/p/q' } }));
  b.hd.as(AGENT);
  b.hd.api('pushPassword', { payload: 'x' });
  assert.equal(b.calls[1].url, 'https://eu.pwpush.com/api/v2/pushes');
  const c = setup();
  c.setReply(() => ({ code: 301, headers: { Location: 'http://evil.example/api/v2/pushes' }, body: '' }));
  c.hd.as(AGENT);
  assert.throws(() => c.hd.api('pushPassword', { payload: 'x' }), /not https/);
  assert.equal(c.calls.length, 1, 'password never sent over http');
});

test('a redirect to the sign-in page asks for a token', () => {
  const { hd, setReply } = setup();
  setReply(() => ({ code: 302, headers: { Location: 'https://pwpush.com/users/sign_in' }, body: '' }));
  hd.as(AGENT);
  assert.throws(() => hd.api('pushPassword', { payload: 'x' }), /API token in Settings/);
});
