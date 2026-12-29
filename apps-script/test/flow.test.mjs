import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk } from './fakes.mjs';

const MAILBOX = 'helpdesk@beth-tikvah.org';
const ADMIN = 'max.thalhammer@beth-tikvah.org';
const AGENT1 = 'agent1@beth-tikvah.org';
const AGENT2 = 'agent2@beth-tikvah.org';
const ANA = 'ana@beth-tikvah.org';
const BOB = 'bob@beth-tikvah.org';
const YY = String(new Date().getFullYear()).slice(2);
const REF1 = 'BTC-' + YY + '-001';

function fresh() {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.as(ADMIN);
  const teams = hd.api('listTeams');
  hd.api('saveTeam', { id: teams[0].id, name: 'IT Support', strategy: 'ROUND_ROBIN', members: [AGENT1, AGENT2] });
  return hd;
}

const sentTo = (hd, email) => hd.gmail.sent.filter((s) => (s.parsed.headers.to || '').includes(email) || (s.parsed.headers.cc || '').includes(email));

test('setup creates sheets, triggers, seed data and admin', () => {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.ctx.setup(); // idempotent
  const names = hd.spreadsheet().getSheets().map((s) => s.getName());
  assert.deepEqual(names.sort(), ['Automations', 'Canned', 'Categories', 'Events', 'MailLog', 'Messages', 'RequestTypes', 'Rules', 'Tasks', 'Teams', 'Tickets', 'Users']);
  assert.deepEqual(hd.triggers.map((t) => t.getHandlerFunction()).sort(), ['hourlyMaintenance', 'processInbox']);
  hd.as(ADMIN);
  assert.equal(hd.api('me').isAdmin, true);
  assert.equal(hd.api('listRules').length, 6);
  assert.equal(hd.api('categories').length, 8);
  hd.as(ANA);
  assert.throws(() => hd.ctx.setup(), /Run this as the help desk account/);
});

test('setup refuses to run as anyone but the help desk account', () => {
  const hd = loadHelpdesk({ mailbox: ADMIN, user: ADMIN });
  assert.throws(() => hd.ctx.setup(), /must run as helpdesk@beth-tikvah\.org/);
  assert.equal(hd.triggers.length, 0);
});

test('owners manage the system from their own account', () => {
  const hd = fresh();
  hd.as(ADMIN);
  assert.equal(hd.api('me').isOwner, true);
  let st = hd.api('systemStatus');
  assert.equal(st.scriptAccount, MAILBOX);
  assert.equal(st.mailChecking, true);
  assert.deepEqual([...st.owners], [ADMIN]);

  st = hd.api('setMailProcessing', { on: false });
  assert.equal(st.mailChecking, false);
  assert.equal(st.mailPaused, true);
  assert.deepEqual(hd.triggers.map((t) => t.getHandlerFunction()), ['hourlyMaintenance']);
  st = hd.api('repairSetup');
  assert.equal(st.mailChecking, true);
  assert.equal(hd.triggers.length, 2);

  hd.api('grantAccess', { what: 'script' });
  hd.api('grantAccess', { what: 'data' });
  hd.api('grantAccess', { what: 'attachments' });
  assert.deepEqual(hd.state.shared.map((x) => x[1]), [ADMIN, ADMIN, ADMIN]);
  assert.equal(hd.state.shared[0][0], 'SCRIPT_ID');

  // add a second owner; they become an admin and can use owner tools
  st = hd.api('saveOwners', { owners: ADMIN + '\n' + AGENT1 });
  assert.deepEqual([...st.owners].sort(), [AGENT1, ADMIN].sort());
  hd.as(AGENT1);
  assert.equal(hd.api('me').isAdmin, true);
  assert.equal(hd.api('me').isOwner, true);
  // the code-defined owner can't be removed; nobody can remove themselves
  st = hd.api('saveOwners', { owners: AGENT1 });
  assert.ok(st.owners.includes(ADMIN));
  assert.throws(() => hd.api('saveOwners', { owners: ADMIN }), /cannot remove yourself/);

  // plain admins can't use owner tools or change owners via settings
  hd.as(ADMIN);
  hd.api('saveUser', { email: AGENT2, role: 'ADMIN' });
  hd.as(AGENT2);
  assert.equal(hd.api('me').isOwner, false);
  assert.throws(() => hd.api('systemStatus'), /Only help desk owners/);
  assert.throws(() => hd.api('grantAccess', { what: 'script' }), /Only help desk owners/);
  hd.api('saveSettings', { bootstrapAdmins: AGENT2 });
  hd.as(AGENT2);
  assert.equal(hd.api('me').isOwner, false);
});

test('a trigger created under the wrong account does nothing', () => {
  const hd = fresh();
  hd.props.set('SCRIPT_ACCOUNT', 'someone-else@beth-tikvah.org');
  hd.gmail.deliver({ from: ANA, to: MAILBOX, subject: 'x', text: 'y' });
  assert.deepEqual({ ...hd.ctx.processInbox() }, { skipped: 'wrong account' });
});

test('email → ticket with auto-assignment, acknowledgement and threading', () => {
  const hd = fresh();
  hd.gmail.deliver({
    from: 'Ana Lopez <ana@beth-tikvah.org>',
    cc: 'Bob <bob@beth-tikvah.org>, helpdesk@beth-tikvah.org',
    subject: 'The office printer is jammed',
    text: 'It shows error 52.\n\n--\nAna',
    messageId: '<orig-1@mail.gmail.com>',
    attachments: [{ filename: 'photo.jpg', mimeType: 'image/jpeg', content: 'JPEGDATA' }],
  });
  const res = hd.ctx.processInbox();
  assert.equal(res.created, 1);

  hd.as(AGENT1);
  const list = hd.api('listTickets', { view: 'open' });
  assert.equal(list.total, 1);
  const t = list.items[0];
  assert.equal(t.id, 1);
  assert.equal(t.categoryName, 'Printing');
  assert.equal(t.teamName, 'IT Support');
  assert.equal(t.assigneeEmail, AGENT1, 'round robin starts with the first member');
  assert.equal(t.status, 'OPEN');
  assert.deepEqual([...t.watchers], [BOB]);
  assert.match(t.autoRules, /Printers/);

  // processed mail is labelled and archived, and not processed twice
  const m = [...hd.gmail.messages.values()].find((x) => x.labelIds.includes('Label_1'));
  assert.ok(m && !m.labelIds.includes('INBOX') && !m.labelIds.includes('UNREAD'));
  assert.equal(hd.ctx.processInbox().processed, 0);

  // acknowledgement to requester (cc watcher), tagged and threaded on the original
  const ack = sentTo(hd, ANA)[0];
  assert.equal(ack.parsed.subject, '[' + REF1 + '] The office printer is jammed');
  assert.equal(ack.parsed.headers['in-reply-to'], '<orig-1@mail.gmail.com>');
  assert.equal(ack.parsed.headers['auto-submitted'], 'auto-generated');
  assert.match(ack.parsed.headers.cc, /bob@/);
  assert.equal(ack.threadId, 't1', 'reply goes in the same Gmail thread');
  // agent notification
  assert.ok(sentTo(hd, AGENT1).some((s) => /assigned to you/.test(s.parsed.subject)));

  // the attachment made it to Drive and can be downloaded by the requester
  const detail = hd.api('getTicket', { id: 1 });
  const att = detail.messages[0].attachments[0];
  assert.equal(att.name, 'photo.jpg');
  hd.as(ANA);
  const dl = hd.api('getAttachment', { ticketId: 1, fileId: att.fileId });
  assert.equal(Buffer.from(dl.data, 'base64').toString(), 'JPEGDATA');

  // agent replies from the web → requester gets it with threading headers
  hd.as(AGENT1);
  const before = hd.gmail.sent.length;
  hd.api('reply', { ticketId: 1, body: 'Please open tray 2 and remove the paper.' });
  const reply = hd.gmail.sent[before];
  assert.equal(reply.parsed.subject, 'Re: [' + REF1 + '] The office printer is jammed');
  assert.match(reply.parsed.text, /open tray 2/);
  assert.match(reply.parsed.headers.references, /orig-1/);
  let d = hd.api('getTicket', { id: 1 });
  assert.equal(d.ticket.status, 'PENDING');
  assert.ok(d.ticket.firstResponseAt);

  // internal note is not emailed to the requester and hidden from them
  const n = hd.gmail.sent.length;
  hd.api('reply', { ticketId: 1, body: 'Tray 2 roller is worn, order a new one', internal: true });
  assert.ok(hd.gmail.sent.slice(n).every((s) => !(s.parsed.headers.to || '').includes(ANA)));

  // requester replies by email (In-Reply-To our reply) → appended, quoted text stripped, reopened
  hd.gmail.deliver({
    from: 'Ana Lopez <ana@beth-tikvah.org>',
    subject: 'Re: [' + REF1 + '] The office printer is jammed',
    text: 'Done, it works now!\n\nOn Mon, Dec 21 Help Desk wrote:\n> Please open tray 2',
    inReplyTo: reply.messageId,
    threadId: 't1',
  });
  assert.equal(hd.ctx.processInbox().appended, 1);
  d = hd.api('getTicket', { id: 1 });
  assert.equal(d.messages.at(-1).body, 'Done, it works now!');
  assert.equal(d.ticket.status, 'OPEN');
  assert.ok(sentTo(hd, AGENT1).some((s) => /Ana Lopez replied/.test(s.parsed.subject)));

  hd.as(ANA);
  const mine = hd.api('getTicket', { id: 1 });
  assert.equal(mine.messages.length, 3, 'internal note hidden');
  assert.equal(mine.events.length, 0);
});

test('reply matched by subject tag only, and closed tickets get a follow-up', () => {
  const hd = fresh();
  hd.gmail.deliver({ from: ANA, subject: 'Need a new mouse', text: 'mine is broken' });
  hd.ctx.processInbox();
  hd.gmail.deliver({ from: ANA, subject: 'RE: [' + REF1 + '] Need a new mouse', text: 'any update?' });
  assert.equal(hd.ctx.processInbox().appended, 1);
  hd.as(AGENT1);
  hd.api('updateTicket', { id: 1, patch: { status: 'CLOSED' } });
  hd.gmail.deliver({ from: ANA, subject: 'RE: [' + REF1 + '] Need a new mouse', text: 'it broke again' });
  assert.equal(hd.ctx.processInbox().created, 1);
  const t2 = hd.api('getTicket', { id: 2 });
  assert.deepEqual([...t2.ticket.tags], ['follow-up']);
  assert.equal(t2.ticket.subject, 'Need a new mouse');
});

test('loops, auto-replies and disallowed domains are skipped', () => {
  const hd = fresh();
  hd.as(ADMIN);
  hd.api('saveSettings', { allowedDomains: 'beth-tikvah.org' });
  hd.gmail.deliver({ from: 'Ana <ana@beth-tikvah.org>', subject: 'Automatic reply: away', text: 'I am out' });
  hd.gmail.deliver({ from: ANA, subject: 'x', text: 'y', headers: { 'Auto-Submitted': 'auto-replied' } });
  hd.gmail.deliver({ from: MAILBOX, subject: 'loop', text: 'loop' });
  hd.gmail.deliver({ from: 'spam@elsewhere.com', subject: 'Buy now', text: 'cheap' });
  const r = hd.ctx.processInbox();
  assert.equal(r.skipped, 4);
  assert.equal(r.created, 0);
  const log = hd.api('mailLog', {});
  assert.equal(log.length, 4);
  assert.ok(log.some((l) => /not allowed/.test(l.note)));
});

test('formula-looking text is stored as text', () => {
  const hd = fresh();
  hd.gmail.deliver({ from: ANA, subject: '=HYPERLINK("http://evil","x")', text: '=1+1' });
  hd.ctx.processInbox();
  hd.as(AGENT1);
  const t = hd.api('getTicket', { id: 1 });
  assert.equal(t.ticket.subject, '=HYPERLINK("http://evil","x")');
  assert.equal(t.messages[0].body, '=1+1');
});

test('role checks: requesters only see their own tickets and cannot use staff tools', () => {
  const hd = fresh();
  hd.as(ANA);
  const t = hd.api('createTicket', { subject: 'Laptop slow', description: 'very slow', priority: 'LOW' });
  assert.equal(t.channel, 'WEB');
  hd.as(BOB);
  assert.equal(hd.api('listTickets', { view: 'all' }).total, 0, 'requester view is forced');
  assert.throws(() => hd.api('getTicket', { id: t.id }), /do not have access/);
  assert.throws(() => hd.api('updateTicket', { id: t.id, patch: { status: 'CLOSED' } }), /Only help desk agents/);
  assert.throws(() => hd.api('listRules'), /administrators/);
  assert.throws(() => hd.api('nope'), /Unknown method/);
  hd.as(AGENT1);
  assert.throws(() => hd.api('saveSettings', {}), /administrators/);
  assert.throws(() => hd.api('updateTicket', { id: t.id, patch: { assigneeEmail: BOB } }), /only be assigned to agents/);
  hd.as('');
  assert.throws(() => hd.api('me'), /sign in/);
});

test('agents create on behalf, bulk update, merge and SLA / auto-close maintenance', () => {
  const hd = fresh();
  hd.as(AGENT2);
  const a = hd.api('createTicket', { subject: 'Projector', description: 'no signal', requesterEmail: BOB, assigneeEmail: AGENT2, priority: 'URGENT' });
  const b = hd.api('createTicket', { subject: 'Projector again', description: 'still no signal', requesterEmail: ANA });
  assert.equal(a.requesterEmail, BOB);
  assert.equal(a.assigneeEmail, AGENT2);
  hd.api('bulkUpdate', { ids: [a.id, b.id], patch: { priority: 'HIGH' } });
  const merged = hd.api('mergeTicket', { id: b.id, intoId: a.id });
  assert.equal(merged.messages.length, 2);
  assert.ok(merged.ticket.watchers.includes(ANA));
  assert.equal(hd.api('getTicket', { id: b.id }).ticket.status, 'CLOSED');

  // SLA: make ticket a overdue, maintenance notifies once
  hd.g(`Db.table('Tickets').update(${a.id}, { firstResponseDue: '2000-01-01T00:00:00.000Z' })`);
  const n = hd.gmail.sent.length;
  assert.equal(hd.ctx.hourlyMaintenance().reminded, 1);
  assert.ok(hd.gmail.sent.slice(n).some((s) => /SLA overdue/.test(s.parsed.subject)));
  assert.equal(hd.ctx.hourlyMaintenance().reminded, 0);
  hd.as(AGENT2);
  assert.equal(hd.api('dashboard').overdue, 1);

  // resolve → requester notified; old resolution gets auto-closed
  hd.api('updateTicket', { id: a.id, patch: { status: 'RESOLVED' } });
  assert.ok(sentTo(hd, BOB).some((s) => /resolved/.test(s.parsed.text)));
  hd.g(`Db.table('Tickets').update(${a.id}, { resolvedAt: '2000-01-01T00:00:00.000Z' })`);
  assert.equal(hd.ctx.hourlyMaintenance().closed, 1);
  hd.as(AGENT2);
  assert.equal(hd.api('getTicket', { id: a.id }).ticket.status, 'CLOSED');
});

test('rules admin: save, reorder, test and unavailable agents', () => {
  const hd = fresh();
  hd.as(ADMIN);
  const rules = hd.api('saveRule', { name: 'Zoom', keywords: 'zoom, webcam', assignAgentEmail: AGENT2, setPriority: 'HIGH', addTags: 'av' });
  const zoom = rules.find((r) => r.name === 'Zoom');
  hd.api('reorderRules', { ids: [zoom.id, ...rules.filter((r) => r.id !== zoom.id).map((r) => r.id)] });
  const dry = hd.api('testRules', { subject: 'Zoom webcam not working', description: '' });
  assert.equal(dry.matchedRules[0].name, 'Zoom');
  assert.equal(dry.priority, 'HIGH');
  assert.throws(() => hd.api('saveRule', { name: 'bad', keywords: '/(oops/' }), /Invalid regular expression/);

  hd.api('saveUser', { email: AGENT2, available: false });
  hd.as(ANA);
  const t = hd.api('createTicket', { subject: 'Zoom camera', description: 'black screen' });
  assert.equal(t.assigneeEmail, AGENT1, 'unavailable agent is skipped; falls back to their team');
  assert.equal(t.priority, 'HIGH');
  assert.deepEqual([...t.tags], ['av']);
});

test('Chrome extension API: session token required for doPost', () => {
  const hd = fresh();
  hd.as(ANA);
  const session = JSON.parse(hd.ctx.doGet({ parameter: { api: 'session' } }).content);
  assert.equal(session.ok, true);
  assert.equal(session.data.email, ANA);
  const post = (body) => JSON.parse(hd.ctx.doPost({ postData: { contents: JSON.stringify(body) } }).content);
  assert.equal(post({ method: 'me' }).code, 401);
  assert.equal(post({ method: 'me', token: 'forged' }).code, 401);
  const created = post({
    method: 'createTicket',
    token: session.data.token,
    args: { subject: 'Site broken', description: 'blank page', channel: 'EXTENSION', sourceUrl: 'https://example.org/x', screenshot: 'data:image/jpeg;base64,' + Buffer.from('IMG').toString('base64') },
  });
  assert.equal(created.ok, true, created.error);
  assert.equal(created.data.channel, 'EXTENSION');
  const d = post({ method: 'getTicket', token: session.data.token, args: { id: created.data.id } });
  assert.equal(d.data.messages[0].attachments[0].name, 'screenshot.jpg');
  assert.match(d.data.messages[0].body, /Page: https:\/\/example.org\/x/);
  hd.as(BOB);
  assert.equal(post({ method: 'me', token: session.data.token }).code, 401, "Ana's token does not work for Bob");
});

test('no notification or mail errors were swallowed', () => {
  const hd = fresh();
  hd.gmail.deliver({ from: ANA, subject: 'Wifi down', text: 'no internet' });
  hd.ctx.processInbox();
  hd.as(AGENT1);
  hd.api('reply', { ticketId: 1, body: 'Rebooted the router', status: 'RESOLVED' });
  hd.ctx.hourlyMaintenance();
  assert.deepEqual(hd.state.errors, []);
});

test('a failing message is labelled Failed, logged, and does not block the rest', () => {
  const hd = fresh();
  hd.gmail.deliver({ from: ANA, subject: 'first', text: 'one' });
  hd.gmail.deliver({ from: BOB, subject: 'second', text: 'two' });
  const realGet = hd.gmail.service().Users.Messages.get;
  hd.ctx.Gmail.Users.Messages.get = (u, id, o) => {
    if (id === 'm1') throw new Error('Gmail hiccup');
    return realGet(u, id, o);
  };
  const r = hd.ctx.processInbox();
  assert.equal(r.errors, 1);
  assert.equal(r.created, 1);
  const failedLabel = hd.gmail.labels.find((l) => l.name === 'Helpdesk/Failed');
  assert.ok(hd.gmail.messages.get('m1').labelIds.includes(failedLabel.id));
  assert.ok(hd.gmail.messages.get('m1').labelIds.includes('INBOX'), 'failed mail stays in the inbox');
  assert.equal(hd.ctx.processInbox().processed, 0, 'not retried every minute');
  hd.state.errors.length = 0;
  // overlapping runs are skipped
  hd.props.set('inboxRunUntil', String(Date.now() + 60000));
  assert.match(hd.ctx.processInbox().skipped, /in progress/);
});

test('requester-list rules give defined people a custom SLA', () => {
  const hd = fresh();
  hd.as(ADMIN);
  assert.throws(() => hd.api('saveRule', { name: 'x', requesterEmails: 'not-an-email' }), /valid email/);
  assert.throws(() => hd.api('saveRule', { name: 'x' }), /keyword or requester/);
  assert.throws(() => hd.api('saveRule', { name: 'x', requesterEmails: BOB, slaFirstResponseHours: 'soon' }), /number of hours/);
  const rules = hd.api('saveRule', { name: 'Clergy & leadership', requesterEmails: 'Bob@beth-tikvah.org\nrabbi@beth-tikvah.org', slaFirstResponseHours: '0.5', slaResolutionHours: '', addTags: 'vip' });
  const vip = rules.find((r) => r.name === 'Clergy & leadership');
  assert.deepEqual([...vip.requesterEmails], [BOB, 'rabbi@beth-tikvah.org']);
  assert.equal(vip.slaFirstResponseHours, 0.5);
  assert.equal(vip.slaResolutionHours, null);
  hd.api('reorderRules', { ids: [vip.id, ...rules.filter((r) => r.id !== vip.id).map((r) => r.id)] });

  // dry run
  const dry = hd.api('testRules', { subject: 'hello', requesterEmail: BOB });
  assert.equal(dry.sla.firstResponseHours, 0.5);
  assert.equal(hd.api('testRules', { subject: 'hello', requesterEmail: ANA }).sla, null);

  // Bob emails: 30 minute first response, resolution from the priority (NORMAL = 72h), still routed by keyword rules
  hd.gmail.deliver({ from: 'Bob <bob@beth-tikvah.org>', subject: 'Printer is offline', text: 'help' });
  hd.ctx.processInbox();
  hd.as(AGENT1);
  const t = hd.api('getTicket', { id: 1 }).ticket;
  const mins = (iso) => Math.round((new Date(iso) - new Date(t.createdAt)) / 60000);
  assert.equal(mins(t.firstResponseDue), 30);
  assert.equal(mins(t.resolutionDue), 72 * 60);
  assert.equal(t.slaOverride.rule, 'Clergy & leadership');
  assert.deepEqual([...t.tags], ['vip']);
  assert.equal(t.categoryName, 'Printing', 'keyword rules still apply');

  // changing priority keeps the custom first-response target
  const t2 = hd.api('updateTicket', { id: 1, patch: { priority: 'URGENT' } }).ticket;
  assert.equal(mins(t2.firstResponseDue), 30);
  assert.equal(mins(t2.resolutionDue), 4 * 60);

  // Ana (not on the list) gets the normal targets
  hd.as(ANA);
  const a = hd.api('createTicket', { subject: 'Mouse', description: 'broken' });
  assert.equal(a.slaOverride, null);
  assert.equal(Math.round((new Date(a.firstResponseDue) - new Date(a.createdAt)) / 60000), 8 * 60);

  // custom SLA applies even when an agent creates the ticket with an explicit assignee
  hd.as(AGENT1);
  const b = hd.api('createTicket', { subject: 'Projector', description: 'x', requesterEmail: 'rabbi@beth-tikvah.org', assigneeEmail: AGENT2 });
  assert.equal(b.assigneeEmail, AGENT2);
  assert.equal(b.slaOverride.firstResponseHours, 0.5);
});

test('new columns are added to an existing spreadsheet automatically', () => {
  const hd = fresh();
  const sheet = hd.spreadsheet().getSheetByName('Rules');
  const header = sheet.data[0];
  const idx = header.indexOf('requesterEmails');
  for (const row of sheet.data) row.splice(idx); // simulate a sheet from the previous version
  hd.as(ADMIN);
  hd.api('saveRule', { name: 'VIP', requesterEmails: BOB, slaFirstResponseHours: 1 });
  assert.ok(sheet.data[0].includes('slaResolutionHours'));
  assert.equal(hd.api('listRules').find((r) => r.name === 'VIP').slaFirstResponseHours, 1);
});

test('script runs in a shared apps account; helpdesk@ receives and sends', () => {
  const APPS = 'apps@beth-tikvah.org';
  const hd = loadHelpdesk({ mailbox: APPS, user: APPS });
  hd.gmail.sendAs = [{ sendAsEmail: APPS, isPrimary: true }];
  hd.props.set('SCRIPT_ACCOUNT', APPS);
  hd.ctx.setup();
  hd.as(ADMIN);
  let s = hd.api('getSettings');
  assert.equal(s.mailbox, MAILBOX);
  assert.equal(s.scriptAccount, APPS);
  assert.equal(s.sendAsStatus, 'missing');
  assert.match(s.mailStartDate, /^\d{4}\/\d{2}\/\d{2}$/);
  hd.gmail.sendAs.push({ sendAsEmail: MAILBOX, verificationStatus: 'accepted' });
  assert.equal(hd.api('getSettings').sendAsStatus, 'accepted');

  // mail for other apps in the shared account is left alone
  hd.gmail.deliver({ from: 'vendor@example.com', to: APPS, subject: 'Your invoice', text: 'pay me' });
  // forwarded help desk mail (Delivered-To helpdesk@), and a message that only CCs the help desk
  hd.gmail.deliver({ from: ANA, to: MAILBOX, deliveredTo: MAILBOX, subject: 'Printer offline', text: 'help', cc: 'apps@beth-tikvah.org' });
  hd.gmail.deliver({ from: BOB, to: 'someone@beth-tikvah.org', cc: MAILBOX, subject: 'Wifi slow', text: 'slow' });
  const r = hd.ctx.processInbox();
  assert.equal(r.created, 2);
  assert.ok(hd.gmail.messages.get('m1').labelIds.includes('INBOX'), 'unrelated mail untouched');
  assert.ok(!hd.gmail.messages.get('m1').labelIds.includes('Label_1'));

  // replies go out From helpdesk@ with Reply-To helpdesk@; neither own address becomes a CC
  hd.as(ANA);
  const t = hd.api('getTicket', { id: 1 }).ticket;
  assert.deepEqual([...t.watchers], []);
  const ack = hd.gmail.sent.find((x) => x.parsed.headers.to === ANA);
  assert.match(ack.parsed.headers.from, /<helpdesk@beth-tikvah\.org>/);
  assert.equal(ack.parsed.headers['reply-to'], MAILBOX);

  // mail from either own address never creates a ticket
  hd.gmail.deliver({ from: APPS, to: MAILBOX, subject: 'loop', text: 'x' });
  hd.gmail.deliver({ from: MAILBOX, to: MAILBOX, subject: 'loop2', text: 'x' });
  assert.equal(hd.ctx.processInbox().created, 0);

});

test('ticket numbers are BTC-YY-NNN, count per year, and resolve from text', () => {
  const hd = fresh();
  hd.as(ANA);
  const a = hd.api('createTicket', { subject: 'one', description: 'x' });
  const b = hd.api('createTicket', { subject: 'two', description: 'x' });
  assert.equal(a.ref, REF1);
  assert.equal(b.ref, 'BTC-' + YY + '-002');
  // a ticket dated last year gets last year's sequence
  hd.as(ADMIN);
  const last = String(Number(YY) - 1).padStart(2, '0');
  hd.g("Db.table('Tickets').insert({ id: 99, subject: 'old', status: 'CLOSED', priority: 'NORMAL', createdAt: '20" + last + "-06-01T12:00:00Z', updatedAt: '20" + last + "-06-01T12:00:00Z', tags: [], watchers: [], refs: [] })");
  assert.equal(hd.g('Refs.backfill()'), 1);
  assert.equal(hd.g('Refs.of(99)'), 'BTC-' + last + '-001');
  assert.equal(hd.g('Refs.next()'), 'BTC-' + YY + '-003');
  // search and merge accept the number in several forms
  assert.equal(hd.api('listTickets', { view: 'all', q: 'btc-' + YY + '-2' }).items[0].subject, 'two');
  assert.equal(hd.api('listTickets', { view: 'all', q: '2' }).items[0].subject, 'two');
  hd.api('mergeTicket', { id: b.id, intoId: REF1 });
  assert.equal(hd.api('getTicket', { id: b.id }).ticket.mergedIntoRef, REF1);
  // an email reply that mentions the number lands on that ticket
  hd.gmail.deliver({ from: ANA, to: MAILBOX, subject: 'Re: ' + REF1 + ' one', text: 'still broken' });
  hd.ctx.processInbox();
  hd.as(ADMIN);
  assert.equal(hd.api('getTicket', { id: a.id }).messages.length >= 2, true);
});

test('ticket links let outside requesters read and reply without signing in', () => {
  const hd = fresh();
  const EXT = 'guest@gmail.com';
  hd.gmail.deliver({ from: EXT, to: MAILBOX, subject: 'Livestream not working', text: 'No video on the stream' });
  hd.ctx.processInbox();
  const ack = hd.gmail.sent.find((s) => s.parsed.headers.to === EXT);
  const m = /\?t=(\d+\.[A-Za-z0-9_-]{32})/.exec(ack.parsed.text);
  assert.ok(m, 'requester email carries a ticket link');
  const token = m[1];

  // staff add an internal note and a public reply
  hd.as(AGENT1);
  hd.api('reply', { ticketId: 1, body: 'Vendor case 42', internal: true });
  hd.api('reply', { ticketId: 1, body: 'Try restarting the encoder.' });
  const staffMail = hd.gmail.sent.filter((s) => s.parsed.headers.to === AGENT1 || (s.parsed.headers.to || '').includes(AGENT1));
  assert.ok(staffMail.every((s) => !/\?t=/.test(s.parsed.text)), 'staff emails keep the sign-in link');

  // nobody is signed in on the public page
  hd.as('');
  const L = (method, args) => JSON.parse(JSON.stringify(hd.ctx.linkCall(token, method, args)));
  const boot = L('bootstrap');
  assert.equal(boot.me.email, EXT);
  assert.equal(boot.me.isAgent, false);
  assert.equal(boot.link.ticketId, 1);
  const view = L('getTicket', { id: 999 }); // id is forced to the link's ticket
  assert.equal(view.ticket.id, 1);
  assert.deepEqual(view.messages.map((x) => x.body), ['No video on the stream', 'Try restarting the encoder.']);
  L('reply', { ticketId: 2, body: 'Restarted, works now!', internal: true });
  hd.as(AGENT1);
  const after = hd.api('getTicket', { id: 1 }).messages;
  const last = after[after.length - 1];
  assert.equal(last.body, 'Restarted, works now!');
  assert.equal(last.internal, false);
  assert.equal(last.authorEmail, EXT);

  // limits: other methods, bad or altered tokens
  hd.as('');
  assert.throws(() => L('listTickets', {}), /Not available/);
  assert.throws(() => L('updateTicket', { id: 1, patch: { status: 'CLOSED' } }), /Not available/);
  assert.throws(() => hd.ctx.linkCall('2.' + token.split('.')[1], 'getTicket', {}), /not valid/);
  assert.throws(() => hd.ctx.linkCall(token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'), 'getTicket', {}), /not valid/);
  assert.equal(hd.g('Links.verify')('1.short'), 0);

  // a staff member opening their own ticket's link only gets requester rights there
  hd.as(AGENT2);
  const own = hd.api('createTicket', { subject: 'My laptop', description: 'slow' });
  hd.as('');
  const ownToken = hd.g('Links.token')(own.id);
  assert.equal(JSON.parse(JSON.stringify(hd.ctx.linkCall(ownToken, 'bootstrap', {}))).me.isAgent, false);
  hd.as(ADMIN);
  const ownerToken = hd.g('Links.token')(hd.api('createTicket', { subject: 'Owner ticket', description: 'x' }).id);
  hd.as('');
  assert.equal(JSON.parse(JSON.stringify(hd.ctx.linkCall(ownerToken, 'bootstrap', {}))).me.isOwner, false);
});

test('staff notifications: owners hear about every new ticket, empty teams fall back, failures are logged', () => {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.as(ADMIN);
  // the seeded team has no members; one agent exists
  hd.api('saveUser', { email: AGENT1, role: 'AGENT' });
  const toList = (s) => (s.parsed.headers.to || '').toLowerCase();
  const agentMail = () => hd.gmail.sent.filter((s) => /^\[Agent\]/.test(s.parsed.subject));

  hd.gmail.deliver({ from: ANA, to: MAILBOX, subject: 'Laptop will not boot', text: 'black screen' });
  hd.ctx.processInbox();
  let mails = agentMail();
  assert.ok(mails.some((s) => toList(s).includes(AGENT1)), 'team without members falls back to available agents');
  assert.ok(mails.some((s) => toList(s).includes(ADMIN)), 'owner is told about every new ticket');
  assert.equal(mails.filter((s) => toList(s).includes(ADMIN)).length, 1, 'once');

  // the owner creates a ticket that a rule assigns to them: they still hear about it
  hd.api('saveTeam', { id: hd.api('listTeams')[0].id, name: 'IT Support', strategy: 'ROUND_ROBIN', members: [ADMIN] });
  hd.as(ADMIN);
  const before = agentMail().length;
  const t = hd.api('createTicket', { subject: 'Printer offline', description: 'the printer', requesterEmail: BOB });
  assert.equal(t.assigneeEmail, ADMIN);
  assert.equal(agentMail().length, before + 1);
  // ...but not when they pick themselves as assignee
  const n = agentMail().length;
  hd.api('createTicket', { subject: 'Self', description: 'x', requesterEmail: BOB, assigneeEmail: ADMIN });
  assert.equal(agentMail().length, n);

  // the always-notify list can be changed or cleared
  hd.api('saveSettings', { alwaysNotify: 'rabbi@beth-tikvah.org' });
  assert.deepEqual([...hd.api('getSettings').alwaysNotifyList], ['rabbi@beth-tikvah.org']);
  hd.api('saveSettings', { alwaysNotify: '' });
  hd.gmail.deliver({ from: BOB, to: MAILBOX, subject: 'Wifi slow', text: 'slow' });
  hd.ctx.processInbox();
  assert.ok(!agentMail().some((s) => toList(s).includes('rabbi@')));

  // sends and failures show in the Mail log
  let log = hd.api('mailLog', {});
  assert.ok(log.some((r) => r.status === 'notified' && /→/.test(r.note)));
  const send = hd.ctx.Gmail.Users.Messages.send;
  hd.ctx.Gmail.Users.Messages.send = () => {
    throw new Error('Service invoked too many times for one day: email.');
  };
  hd.gmail.deliver({ from: ANA, to: MAILBOX, subject: 'Phone dead', text: 'no tone' });
  hd.ctx.processInbox();
  hd.ctx.Gmail.Users.Messages.send = send;
  log = hd.api('mailLog', {});
  assert.ok(log.some((r) => r.status === 'notify-failed' && /too many times/.test(r.note)));
});

test('an agent who comments on an unassigned ticket takes it', () => {
  const hd = fresh();
  hd.as(ADMIN);
  hd.api('saveTeam', { id: hd.api('listTeams')[0].id, name: 'IT Support', strategy: 'NONE', members: [AGENT1, AGENT2] });
  hd.as(ANA);
  const a = hd.api('createTicket', { subject: 'Note first', description: 'x' });
  const b = hd.api('createTicket', { subject: 'Reply first', description: 'x' });
  assert.equal(a.assigneeEmail, '');

  // internal note
  hd.as(AGENT2);
  hd.api('reply', { ticketId: a.id, body: 'Looking into it', internal: true });
  let t = hd.api('getTicket', { id: a.id });
  assert.equal(t.ticket.assigneeEmail, AGENT2);
  assert.equal(t.ticket.status, 'OPEN');
  assert.ok(t.events.some((e) => e.type === 'assignee' && e.data.reason === 'commented'));

  // a second agent commenting doesn't take it over
  hd.as(AGENT1);
  hd.api('reply', { ticketId: a.id, body: 'Me too', internal: true });
  assert.equal(hd.api('getTicket', { id: a.id }).ticket.assigneeEmail, AGENT2);

  // public reply
  hd.api('reply', { ticketId: b.id, body: 'On it' });
  t = hd.api('getTicket', { id: b.id });
  assert.equal(t.ticket.assigneeEmail, AGENT1);
  assert.equal(t.ticket.status, 'PENDING');

  // the requester replying doesn't assign anything; the setting turns it off
  hd.as(ANA);
  const c = hd.api('createTicket', { subject: 'Requester only', description: 'x' });
  hd.api('reply', { ticketId: c.id, body: 'more info' });
  hd.as(ADMIN);
  assert.equal(hd.api('getTicket', { id: c.id }).ticket.assigneeEmail, '');
  hd.api('saveSettings', { assignOnAgentComment: false });
  hd.as(AGENT1);
  hd.api('reply', { ticketId: c.id, body: 'note', internal: true });
  assert.equal(hd.api('getTicket', { id: c.id }).ticket.assigneeEmail, '');
});

test('picture previews: only for files the viewer may see', () => {
  const hd = fresh();
  hd.gmail.deliver({ from: ANA, to: MAILBOX, subject: 'Screen cracked', text: 'see photo', attachments: [{ filename: 'crack.jpg', mimeType: 'image/jpeg', content: 'JPEGDATA' }] });
  hd.ctx.processInbox();
  hd.as(AGENT1);
  const t = hd.api('getTicket', { id: 1 });
  const img = t.messages[0].attachments[0];
  hd.api('reply', { ticketId: 1, body: 'internal pic', internal: true, files: [{ name: 'note.png', mimeType: 'image/png', data: Buffer.from('PNG').toString('base64') }] });
  const noteImg = hd.api('getTicket', { id: 1 }).messages.find((m) => m.internal).attachments[0];
  const thumbs = hd.api('getThumbnails', { ticketId: 1, fileIds: [img.fileId, noteImg.fileId, 'nope'] });
  assert.match(thumbs[img.fileId], /^data:image\/jpeg;base64,/);
  assert.ok(thumbs[noteImg.fileId]);
  assert.equal(thumbs.nope, undefined);
  hd.as(ANA);
  const mine = hd.api('getThumbnails', { ticketId: 1, fileIds: [img.fileId, noteImg.fileId] });
  assert.ok(mine[img.fileId]);
  assert.equal(mine[noteImg.fileId], undefined, 'internal-note pictures stay hidden from the requester');
  hd.as(BOB);
  assert.throws(() => hd.api('getThumbnails', { ticketId: 1, fileIds: [img.fileId] }), /access/);
});

test('staff emails carry the whole conversation and reply to a tagged help desk address', () => {
  const hd = fresh();
  hd.as(ADMIN);
  hd.api('saveTeam', { id: hd.api('listTeams')[0].id, name: 'IT Support', strategy: 'NONE', members: [AGENT1] });
  hd.gmail.deliver({ from: ANA, to: MAILBOX, subject: 'Email not syncing', text: 'My phone stopped syncing mail.' });
  hd.ctx.processInbox();
  hd.as(AGENT1);
  hd.api('reply', { ticketId: 1, body: 'Did you change your password recently?' });
  hd.api('reply', { ticketId: 1, body: 'Probably the stored password.', internal: true });
  hd.gmail.deliver({ from: ANA, to: MAILBOX, subject: 'Re: Email not syncing [BTC-26-001]', text: 'Yes, yesterday.' });
  const before = hd.gmail.sent.length;
  hd.ctx.processInbox();
  const mail = hd.gmail.sent.slice(before).find((s) => /^\[Agent\]/.test(s.parsed.subject));
  assert.ok(mail, 'agent told about the reply');
  const text = mail.parsed.text;
  for (const bit of ['Yes, yesterday.', 'Did you change your password', 'Probably the stored password.', '(internal note)', 'My phone stopped syncing'])
    assert.ok(text.includes(bit), 'transcript includes: ' + bit);
  assert.ok(text.indexOf('Yes, yesterday.') < text.indexOf('My phone stopped'), 'newest first');
  assert.equal((mail.parsed.headers['reply-to'] || '').toLowerCase(), 'helpdesk+btc-26-001@beth-tikvah.org');

  // the agent answers by email to the tagged address: it lands on the ticket, the tag isn't added as a watcher
  hd.gmail.deliver({ from: AGENT1, to: 'helpdesk+btc-26-001@beth-tikvah.org', subject: 'Re: ' + mail.parsed.subject, text: 'Remove and re-add the account.\n\nOn Thu, someone wrote:\n> old stuff' });
  hd.ctx.processInbox();
  hd.as(ADMIN);
  const t = hd.api('getTicket', { id: 1 });
  assert.equal(t.messages.at(-1).body, 'Remove and re-add the account.');
  assert.ok(!(t.ticket.watchers || []).some((w) => w.includes('helpdesk')));
  // a new email to a tagged address doesn't make the help desk a watcher either
  hd.gmail.deliver({ from: BOB, to: 'helpdesk+x@beth-tikvah.org', subject: 'Scanner', text: 'broken' });
  hd.ctx.processInbox();
  assert.deepEqual([...(hd.api('getTicket', { id: 2 }).ticket.watchers || [])], []);
});

test('pending automation: ask for an update after 5 quiet days, resolve after 3 more, any activity restarts the count', () => {
  const hd = fresh();
  hd.as(AGENT2);
  const t = hd.api('createTicket', { subject: 'Scanner', description: 'won’t scan', requesterEmail: BOB, assigneeEmail: AGENT2 });
  hd.api('reply', { ticketId: t.id, body: 'Can you try restarting it?' });
  assert.equal(hd.api('getTicket', { id: t.id }).ticket.status, 'PENDING');
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  const run = () => hd.ctx.hourlyMaintenance();

  // switched on just now: an old quiet ticket isn't chased straight away, only 5 days after switching on
  hd.g(`Db.table('Tickets').update(${t.id}, { updatedAt: '${daysAgo(40)}' })`);
  assert.equal(run().asked, 0);
  hd.props.set('PENDING_AUTOMATION_SINCE', daysAgo(10)); // pretend it was switched on 10 days ago
  // not quiet long enough yet
  hd.g(`Db.table('Tickets').update(${t.id}, { updatedAt: '${daysAgo(4)}' })`);
  assert.equal(run().asked, 0);

  // 6 quiet days: asked once, as a reply on the ticket emailed to the requester
  hd.g(`Db.table('Tickets').update(${t.id}, { updatedAt: '${daysAgo(6)}' })`);
  const n = hd.gmail.sent.length;
  assert.equal(run().asked, 1);
  const mail = hd.gmail.sent.slice(n).filter((s) => (s.parsed.headers.to || '').includes(BOB));
  assert.equal(mail.length, 1);
  assert.match(mail[0].parsed.text, /any update.*\n?[\s\S]*3 days/);
  let d = hd.api('getTicket', { id: t.id });
  assert.equal(d.ticket.status, 'PENDING');
  assert.equal(d.messages[d.messages.length - 1].channel, 'AUTO');
  assert.ok(d.events.some((e) => e.type === 'pending_reminder'));
  assert.deepEqual([run().asked, run().autoResolved], [0, 0], 'asks only once, and waits');

  // 3 more quiet days → resolved (the requester gets the usual "resolved" email)
  const asked = daysAgo(3.5);
  hd.g(`Db.table('Tickets').update(${t.id}, { updatedAt: '${asked}', followUpAt: '${asked}' })`);
  assert.equal(run().autoResolved, 1);
  d = hd.api('getTicket', { id: t.id });
  assert.equal(d.ticket.status, 'RESOLVED');
  assert.ok(d.events.some((e) => e.type === 'auto_resolved'));
  assert.ok(sentTo(hd, BOB).some((s) => /resolved/.test(s.parsed.text)));

  // activity after asking restarts the count: an internal note → not resolved, asked again later
  const t2 = hd.api('createTicket', { subject: 'Mouse', description: 'broken', requesterEmail: ANA, assigneeEmail: AGENT2 });
  hd.api('reply', { ticketId: t2.id, body: 'Is it the wireless one?' });
  hd.g(`Db.table('Tickets').update(${t2.id}, { updatedAt: '${daysAgo(6)}' })`);
  assert.equal(run().asked, 1);
  hd.api('reply', { ticketId: t2.id, body: 'Checked with the office, waiting on Ana.', internal: true });
  hd.g(`Db.table('Tickets').update(${t2.id}, { followUpAt: '${daysAgo(4)}' })`);
  assert.equal(run().autoResolved, 0);
  assert.equal(hd.api('getTicket', { id: t2.id }).ticket.status, 'PENDING');

  // the requester replying moves it back to Open, so nothing more happens
  hd.as(ANA);
  hd.api('reply', { ticketId: t2.id, body: 'Yes, the wireless one.' });
  hd.as(AGENT2);
  assert.equal(hd.api('getTicket', { id: t2.id }).ticket.status, 'OPEN');

  // turned off
  hd.as(ADMIN);
  hd.api('saveSettings', { pendingReminderDays: 0 });
  hd.as(AGENT2);
  hd.api('reply', { ticketId: t2.id, body: 'Try new batteries.' });
  hd.g(`Db.table('Tickets').update(${t2.id}, { updatedAt: '${daysAgo(30)}' })`);
  assert.equal(run().asked, 0);
});

test('automations page: status counts what the next run would do, without doing it; admins only', () => {
  const hd = fresh();
  hd.as(AGENT2);
  const t = hd.api('createTicket', { subject: 'Laptop', description: 'slow', requesterEmail: BOB, assigneeEmail: AGENT2 });
  hd.api('reply', { ticketId: t.id, body: 'Any better after the update?' });
  hd.props.set('PENDING_AUTOMATION_SINCE', new Date(Date.now() - 30 * 86400000).toISOString());
  const sixDays = new Date(Date.now() - 6 * 86400000).toISOString();
  hd.g("Db.table('Tickets').update(" + t.id + ", { updatedAt: '" + sixDays + "' })");
  assert.throws(() => hd.api('automationStatus'), /administrators/);
  hd.as(ADMIN);
  const n = hd.gmail.sent.length;
  const st = hd.api('automationStatus');
  assert.equal(JSON.stringify([st.pending, st.toAsk, st.waitingForReply, st.toResolve]), JSON.stringify([1, 1, 0, 0]));
  assert.equal(hd.gmail.sent.length, n, 'the status check sends nothing');
  assert.equal(hd.api('getTicket', { id: t.id }).ticket.followUpAt || '', '');
  hd.ctx.hourlyMaintenance();
  const st2 = hd.api('automationStatus');
  assert.equal(JSON.stringify([st2.toAsk, st2.waitingForReply]), JSON.stringify([0, 1]));
  assert.equal(st2.recent[0].type, 'pending_reminder');
  // the page saves partial settings
  hd.api('saveSettings', { pendingReminderDays: 7, pendingResolveDays: 0, autoCloseDays: 14 });
  const s = hd.api('getSettings');
  assert.equal(JSON.stringify([s.pendingReminderDays, s.pendingResolveDays, s.autoCloseDays]), JSON.stringify([7, 0, 14]));
  assert.ok(s.pendingDefaultMessage.includes('{resolve_days}'));
});

test('custom automations: build, preview, run once per quiet spell, actions, validation', () => {
  const hd = fresh();
  hd.as(AGENT2);
  const urgent = hd.api('createTicket', { subject: 'Server down', description: 'help', requesterEmail: BOB, priority: 'URGENT' });
  const normal = hd.api('createTicket', { subject: 'Printer', description: 'jam', requesterEmail: ANA });
  const ago = (h) => new Date(Date.now() - h * 3600000).toISOString();
  hd.g("Db.table('Tickets').update(" + urgent.id + ", { updatedAt: '" + ago(3) + "', assigneeEmail: '', status: 'NEW' })");
  hd.g("Db.table('Tickets').update(" + normal.id + ", { updatedAt: '" + ago(3) + "', assigneeEmail: '', status: 'NEW' })");
  const rule = {
    name: 'Chase unassigned urgent',
    conditions: { status: ['NEW', 'OPEN'], priority: ['URGENT'], assigned: 'no' },
    wait: 2, waitFrom: 'activity',
    actions: [{ type: 'assign', value: AGENT2 }, { type: 'tags', value: 'escalated' }, { type: 'note', value: 'Auto-assigned: {subject} was unassigned for 2 hours.' }, { type: 'reply', value: 'Hi {name}, we are on {ticket}.' }],
  };
  assert.throws(() => hd.api('saveAutomation', rule), /administrators/);
  hd.as(ADMIN);
  assert.throws(() => hd.api('saveAutomation', Object.assign({}, rule, { name: '' })), /name/);
  assert.throws(() => hd.api('saveAutomation', Object.assign({}, rule, { actions: [] })), /at least one action/);
  assert.throws(() => hd.api('saveAutomation', Object.assign({}, rule, { actions: [{ type: 'assign', value: BOB }] })), /agents/);
  assert.throws(() => hd.api('saveAutomation', Object.assign({}, rule, { actions: [{ type: 'reply', value: ' ' }] })), /message/);
  const p = hd.api('previewAutomation', rule);
  assert.equal(p.count, 1);
  assert.equal(p.tickets[0].id, urgent.id);
  const saved = hd.api('saveAutomation', rule);
  assert.equal(hd.api('adminAutomations').rules.length, 1);

  const n = hd.gmail.sent.length;
  assert.equal(hd.ctx.hourlyMaintenance().automations, 1);
  const d = hd.api('getTicket', { id: urgent.id });
  assert.equal(d.ticket.assigneeEmail, AGENT2);
  assert.ok(d.ticket.tags.includes('escalated'));
  assert.ok(d.messages.some((m) => m.internal && /Server down was unassigned/.test(m.body)));
  assert.ok(d.events.some((e) => e.type === 'automation' && e.data.name === 'Chase unassigned urgent'));
  assert.ok(hd.gmail.sent.slice(n).some((s) => (s.parsed.headers.to || '').includes(BOB) && /Hi Bob, we are on BTC-/.test(s.parsed.text)));
  assert.equal(hd.api('getTicket', { id: normal.id }).ticket.assigneeEmail || '', '');

  // runs once per quiet spell: a rule that only adds a note would otherwise repeat every hour
  hd.api('saveAutomation', { name: 'Nudge', conditions: { status: ['OPEN'] }, wait: 1, actions: [{ type: 'notify', value: 'Still open: {subject}' }] });
  hd.g("Db.table('Tickets').update(" + urgent.id + ", { updatedAt: '" + ago(2) + "' })");
  const r1 = hd.ctx.hourlyMaintenance().automations;
  assert.equal(r1, 1, 'Nudge fires on the urgent ticket (now Open)');
  assert.equal(hd.ctx.hourlyMaintenance().automations, 0, 'and not again until something happens');
  hd.as(AGENT2);
  // pretend the last run was 4 hours ago, then the agent added a note 2 hours ago
  const fired = hd.g('Tickets.get(' + urgent.id + ').autoFired');
  Object.keys(fired).forEach((k) => (fired[k] = ago(4)));
  hd.g("Db.table('Tickets').update(" + urgent.id + ", { autoFired: " + JSON.stringify(fired) + " })");
  hd.api('reply', { ticketId: urgent.id, body: 'looking', internal: true });
  hd.g("Db.table('Tickets').update(" + urgent.id + ", { updatedAt: '" + ago(2) + "' })");
  assert.equal(hd.ctx.hourlyMaintenance().automations, 1, 'activity starts a new quiet spell');

  // off, then deleted
  hd.as(ADMIN);
  const nudge = hd.api('adminAutomations').rules.find((r) => r.name === 'Nudge');
  hd.api('saveAutomation', Object.assign({}, nudge, { enabled: false }));
  hd.g("Db.table('Tickets').update(" + urgent.id + ", { updatedAt: '" + ago(5) + "' })");
  assert.equal(hd.ctx.hourlyMaintenance().automations, 0);
  hd.api('deleteAutomation', { id: saved.id });
  assert.equal(hd.api('adminAutomations').rules.length, 1);
});
