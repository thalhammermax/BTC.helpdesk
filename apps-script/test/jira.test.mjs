import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk } from './fakes.mjs';

const MAILBOX = 'helpdesk@beth-tikvah.org';
const ADMIN = 'max.thalhammer@beth-tikvah.org';
const YY = String(new Date().getFullYear()).slice(2);
const LY = String(Number(YY) - 1).padStart(2, '0');
const now = Date.now();
const iso = (msAgo) => new Date(now - msAgo).toISOString().replace('Z', '+0000');
const DAY = 86400000;

/** A tiny Jira Cloud: search/jql, comments, service desk request, myself, attachments. */
function fakeJira(issues, comments) {
  const calls = [];
  const ok = (obj) => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify(obj) });
  return {
    calls,
    fetch(url, opts) {
      calls.push(url);
      assert.match(opts.headers.Authorization, /^Basic /);
      const u = new URL(url);
      if (u.pathname === '/rest/api/3/myself') return ok({ displayName: 'Max Thalhammer', emailAddress: ADMIN });
      if (u.pathname === '/rest/api/3/search/jql') {
        const b = JSON.parse(opts.payload);
        const start = Number(b.nextPageToken || 0);
        const page = issues.slice(start, start + b.maxResults);
        const more = start + b.maxResults < issues.length;
        return ok({ issues: page, isLast: !more, nextPageToken: more ? String(start + b.maxResults) : undefined });
      }
      let m = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(u.pathname);
      if (m) {
        const list = comments[m[1]] || [];
        return ok({ comments: list, total: list.length, startAt: 0 });
      }
      m = /^\/rest\/servicedeskapi\/request\/(.+)$/.exec(u.pathname);
      if (m) {
        const i = issues.find((x) => x.key === m[1]);
        return ok({ reporter: { accountId: i.fields.reporter.accountId, emailAddress: i.fields.reporter._email } });
      }
      if (u.pathname === '/rest/api/3/user') return ok({});
      if (u.pathname.startsWith('/files/'))
        return { getResponseCode: () => 200, getBlob: () => hdRef.ctx.Utilities.newBlob('PNGDATA', 'image/png', 'x.png') };
      return { getResponseCode: () => 404, getContentText: () => 'nope' };
    },
    getRequest: () => ({}),
  };
}
let hdRef;

const person = (id, name, email, hidden) => ({ accountId: id, displayName: name, emailAddress: hidden ? undefined : email, _email: email });
const ANA = person('c1', 'Ana Levy', 'ana@beth-tikvah.org', true); // customer: email only via the service desk API
const MAX = person('a1', 'Max Thalhammer', ADMIN);

function issue(key, o) {
  return {
    key,
    fields: {
      summary: o.summary,
      status: o.status || { name: 'Waiting for support', statusCategory: { key: 'indeterminate' } },
      priority: { name: o.priority || 'Medium' },
      reporter: o.reporter || ANA,
      assignee: o.assignee === undefined ? MAX : o.assignee,
      created: o.created,
      updated: o.created,
      resolutiondate: o.resolved || null,
      labels: o.labels || [],
      attachment: o.attachment || [],
      description: null,
    },
    renderedFields: { description: o.html || '<p>' + o.summary.replace('[EXTERNAL] ', '') + ' details</p>' },
  };
}

test('Jira import: numbering by year, joins duplicates, keeps notes internal, copies files', () => {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hdRef = hd;
  hd.ctx.setup();

  // Already here before the import: one ticket that came in by email (also in Jira as BTC-3), one native only.
  hd.gmail.deliver({ from: 'ana@beth-tikvah.org', to: MAILBOX, subject: 'Projector broken', text: 'sanctuary projector' });
  hd.ctx.processInbox();
  hd.as(ADMIN);
  const twoHoursAgo = new Date(now - 2 * 3600000).toISOString();
  hd.g("Db.table('Tickets').update(1, { createdAt: '" + twoHoursAgo + "' }); Db.table('Messages').filter((m) => m.ticketId === 1).forEach((m) => Db.table('Messages').update(m.id, { createdAt: '" + twoHoursAgo + "' }))");
  hd.as('bob@beth-tikvah.org');
  const native = hd.api('createTicket', { subject: 'Only in the new system', description: 'x' });

  const issues = [
    issue('BTC-1', { summary: 'Old printer issue', created: iso(400 * DAY), resolved: iso(399 * DAY), status: { name: 'Resolved', statusCategory: { key: 'done' } }, priority: 'High' }),
    issue('BTC-2', {
      summary: '[EXTERNAL] Wifi down',
      created: iso(10 * DAY),
      priority: 'Highest',
      labels: ['network'],
      attachment: [{ id: '9', filename: 'router.png', mimeType: 'image/png', size: 10, content: 'https://beth-tikvah.atlassian.net/files/9', created: iso(10 * DAY - 60000) }],
    }),
    issue('BTC-3', { summary: 'Projector broken', created: iso(2 * 3600000 - 60000) }),
  ];
  const comments = {
    'BTC-2': [
      { id: 'c1', author: MAX, created: iso(9 * DAY), renderedBody: '<p>Rebooted the router.</p>', properties: [] },
      { id: 'c2', author: MAX, created: iso(9 * DAY - 1000), renderedBody: '<p>Vendor ticket #555</p>', properties: [{ key: 'sd.public.comment', value: { internal: true } }] },
      { id: 'c3', author: ANA, created: iso(8 * DAY), renderedBody: '<p>Still down</p>', properties: [] },
    ],
    'BTC-3': [{ id: 'c4', author: MAX, created: iso(3600000), renderedBody: '<p>On my way</p>', properties: [] }],
  };
  const jira = fakeJira(issues, comments);
  hd.ctx.UrlFetchApp = jira;

  hd.as(ADMIN);
  assert.throws(() => hd.api('jiraConnect', { site: 'evil.com', project: 'BTC', email: ADMIN, token: 't' }), /atlassian\.net/);
  let j = hd.api('jiraConnect', { site: 'https://beth-tikvah.atlassian.net/jira', project: 'btc', email: ADMIN, token: 'secret' });
  assert.equal(j.connected, true);
  assert.equal(j.who, 'Max Thalhammer');

  // plain admins can't touch it
  hd.api('saveUser', { email: 'rachel@beth-tikvah.org', role: 'ADMIN' });
  hd.as('rachel@beth-tikvah.org');
  assert.throws(() => hd.api('jiraStart'), /Only help desk owners/);

  hd.as(ADMIN);
  j = hd.api('jiraStart');
  assert.equal(j.state.status, 'done', JSON.stringify(j.state));
  assert.equal(j.state.imported, 2);
  assert.equal(j.state.matched, 1);
  assert.equal(j.state.attachments, 1);
  assert.deepEqual([...j.state.errors], []);
  assert.equal(j.connected, false, 'token deleted when done');
  assert.equal(hd.props.get('JIRA_AUTH'), undefined);
  assert.ok(!hd.triggers.some((t) => t.getHandlerFunction() === 'jiraImportContinue'));
  assert.ok(![...hd.props.keys()].some((k) => k.startsWith('refFloor-') || k.startsWith('jiraPlan')));

  const all = hd.api('listTickets', { view: 'all', pageSize: 50 }).items;
  const by = (subject) => all.find((t) => t.subject === subject);
  // BTC-1 is last year's first ticket; this year's go in date order: BTC-2, then the email/BTC-3 pair, then the native one
  assert.equal(by('Old printer issue').ref, 'BTC-' + LY + '-001');
  assert.equal(by('Wifi down').ref, 'BTC-' + YY + '-001');
  assert.equal(by('Projector broken').ref, 'BTC-' + YY + '-002');
  assert.equal(by('Only in the new system').ref, 'BTC-' + YY + '-003');
  assert.equal(all.filter((t) => t.subject === 'Projector broken').length, 1, 'duplicate joined, not copied');

  const wifi = hd.api('getTicket', { id: by('Wifi down').id });
  assert.equal(wifi.ticket.externalKey, 'BTC-2');
  assert.equal(wifi.ticket.status, 'OPEN');
  assert.equal(wifi.ticket.priority, 'URGENT');
  assert.equal(wifi.ticket.requesterEmail, 'ana@beth-tikvah.org', 'customer email found via the service desk API');
  assert.equal(wifi.ticket.assigneeEmail, ADMIN);
  assert.ok(wifi.ticket.tags.includes('network'));
  assert.deepEqual(wifi.messages.map((m) => [m.body, m.internal]), [
    ['Wifi down details', false],
    ['Rebooted the router.', false],
    ['Vendor ticket #555', true],
    ['Still down', false],
  ]);
  assert.equal(wifi.messages[0].attachments[0].name, 'router.png');
  assert.equal(wifi.ticket.lastReplyBy, 'REQUESTER');
  assert.equal(by('Old printer issue').status, 'CLOSED');

  const proj = hd.api('getTicket', { id: by('Projector broken').id });
  assert.equal(proj.ticket.externalKey, 'BTC-3');
  assert.deepEqual(proj.messages.map((m) => m.body), ['sanctuary projector', 'On my way']);

  // the requester can't see the internal note
  hd.as('ana@beth-tikvah.org');
  assert.ok(!hd.api('getTicket', { id: by('Wifi down').id }).messages.some((m) => m.internal || /Vendor/.test(m.body)));

  // a reply to an old Jira email ("RE: BTC-2 ...") lands on the imported ticket; no emails were sent by the import
  const sentBefore = hd.gmail.sent.length;
  hd.gmail.deliver({ from: 'ana@beth-tikvah.org', to: MAILBOX, subject: 'RE: BTC-2 [EXTERNAL] Wifi down', text: 'any news?' });
  hd.ctx.processInbox();
  hd.as(ADMIN);
  assert.equal(hd.api('getTicket', { id: by('Wifi down').id }).messages.length, 5);
  assert.ok(hd.gmail.sent.length > sentBefore); // the reply notifies the assignee as usual

  // search by old key and new number; the next new ticket continues the year
  assert.equal(hd.api('listTickets', { view: 'all', q: 'BTC-2' }).items[0].subject, 'Wifi down');
  assert.equal(hd.api('listTickets', { view: 'all', q: 'btc-' + YY + '-3' }).items[0].subject, 'Only in the new system');
  hd.as('bob@beth-tikvah.org');
  assert.equal(hd.api('createTicket', { subject: 'after import', description: 'x' }).ref, 'BTC-' + YY + '-004');

  // running again skips everything
  hd.as(ADMIN);
  hd.api('jiraConnect', { site: 'beth-tikvah.atlassian.net', project: 'BTC', email: ADMIN, token: 'secret' });
  j = hd.api('jiraStart');
  assert.equal(j.state.skipped, 3);
  assert.equal(hd.api('listTickets', { view: 'all', pageSize: 50 }).total, 5);
  assert.equal(native.ref, 'BTC-' + YY + '-002', 'native ticket had its first number before the import');
});
