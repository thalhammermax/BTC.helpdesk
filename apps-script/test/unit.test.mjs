import test from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk, parseMime } from './fakes.mjs';

const hd = loadHelpdesk();
const Rules = hd.g('Rules');
const Mail = hd.g('Mail');

const rule = (o) => ({ id: o.name, name: o.name, enabled: true, position: 1, matchField: 'BOTH', matchMode: 'ANY', keywords: [], excludeKeywords: [], wholeWord: true, addTags: [], stopProcessing: false, ...o });

test('keywords match whole words, prefixes, phrases and regexes', () => {
  const ev = (kw, text, extra = {}) => Rules.evaluate(rule({ name: 'r', keywords: [kw], ...extra }), text, '').matched;
  assert.equal(ev('printer', 'The printer is jammed'), true);
  assert.equal(ev('print', 'The printer is jammed'), false);
  assert.equal(ev('print*', 'Printing fails'), true);
  assert.equal(ev('print', 'printer', { wholeWord: false }), true);
  assert.equal(ev('out of office', 'set my out   of\noffice reply'), true);
  assert.equal(ev('"wifi"', 'WIFI down'), true);
  assert.equal(ev('/vpn|remote desktop/', 'Remote Desktop broken'), true);
  assert.equal(ev('café', 'the Café laptop'), true);
  assert.equal(ev('/(unclosed/', 'anything'), false);
  assert.equal(ev('pass', 'password reset'), false);
});

test('ALL mode, exclusions and field selection', () => {
  const r = rule({ name: 'r', keywords: ['password', 'reset'], matchMode: 'ALL' });
  assert.equal(Rules.evaluate(r, 'password', 'please reset').matched, true);
  assert.equal(Rules.evaluate(r, 'password', '').matched, false);
  const ex = rule({ name: 'x', keywords: ['printer'], excludeKeywords: ['3d printer'] });
  assert.equal(Rules.evaluate(ex, 'our 3D printer', '').matched, false);
  const subj = rule({ name: 's', keywords: ['urgent'], matchField: 'SUBJECT' });
  assert.equal(Rules.evaluate(subj, 'hello', 'urgent').matched, false);
  assert.equal(Rules.evaluate(rule({ name: 'd', keywords: ['x'], enabled: false }), 'x', 'x').matched, false);
});

test('first matching rule wins per field; tags combine; stopProcessing stops', () => {
  const rules = [
    rule({ name: 'a', position: 1, keywords: ['printer'], assignTeamId: 'T1', addTags: ['print'] }),
    rule({ name: 'b', position: 2, keywords: ['printer'], assignTeamId: 'T2', setPriority: 'HIGH', addTags: ['hw', 'print'], stopProcessing: true }),
    rule({ name: 'c', position: 3, keywords: ['printer'], setCategoryId: 'C' }),
  ];
  const out = Rules.run(rules, 'printer broken', '');
  assert.equal(out.teamId, 'T1');
  assert.equal(out.priority, 'HIGH');
  assert.equal(out.categoryId, undefined);
  assert.deepEqual([...out.tags], ['print', 'hw']);
  assert.deepEqual([...out.matchedRules.map((r) => r.name)], ['a', 'b']);
});

test('pickAgent round robin and least loaded', () => {
  const c = [
    { email: 'a', openTickets: 2 },
    { email: 'b', openTickets: 0 },
    { email: 'c', openTickets: 0 },
  ];
  assert.equal(Rules.pickAgent('ROUND_ROBIN', c, null), 'a');
  assert.equal(Rules.pickAgent('ROUND_ROBIN', c, 'a'), 'b');
  assert.equal(Rules.pickAgent('ROUND_ROBIN', c, 'c'), 'a');
  assert.equal(Rules.pickAgent('LEAST_LOADED', c, null), 'b');
  assert.equal(Rules.pickAgent('LEAST_LOADED', c, 'b'), 'c');
  assert.equal(Rules.pickAgent('NONE', c, null), undefined);
  assert.equal(Rules.pickAgent('ROUND_ROBIN', [], null), undefined);
});

test('subjects and ticket tags', () => {
  assert.equal(Mail.cleanSubject('Re: [BTC-26-012] Printer jam'), 'Printer jam');
  assert.deepEqual({ ...hd.g('Refs.parse("btc-26-7")') }, { yy: '26', seq: 7 });
  assert.equal(hd.g('Refs.format("BTC", "26", 7)'), 'BTC-26-007');
  assert.equal(hd.g('Refs.format("BTC", "26", 1234)'), 'BTC-26-1234');
  assert.equal(Mail.cleanSubject('RE: Fwd: [#12] Printer jam'), 'Printer jam');
  assert.equal(Mail.cleanSubject('  '), '(no subject)');
});

test('quoted replies are stripped', () => {
  const gmail = 'Thanks, that fixed it!\n\nOn Tue, Dec 1, 2026 at 9:00 AM Help Desk <helpdesk@beth-tikvah.org> wrote:\n> old text';
  assert.equal(Mail.stripQuotedReply(gmail), 'Thanks, that fixed it!');
  const marker = 'New info here\n\n' + Mail.REPLY_MARKER + '\nold stuff';
  assert.equal(Mail.stripQuotedReply(marker), 'New info here');
  const outlook = 'Still broken\r\n\r\nFrom: Help Desk\r\nSent: Monday\r\nTo: me';
  assert.equal(Mail.stripQuotedReply(outlook), 'Still broken');
  assert.equal(Mail.stripQuotedReply('just text\n> quoted\n>more'), 'just text');
});

test('automated mail is detected', () => {
  assert.equal(Mail.isAutomated({ 'auto-submitted': 'auto-replied' }, 'x', 'a@b.c'), true);
  assert.equal(Mail.isAutomated({ 'auto-submitted': 'no' }, 'x', 'a@b.c'), false);
  assert.equal(Mail.isAutomated({ precedence: 'bulk' }, 'x', 'a@b.c'), true);
  assert.equal(Mail.isAutomated({}, 'Automatic reply: away', 'a@b.c'), true);
  assert.equal(Mail.isAutomated({}, 'hello', 'mailer-daemon@googlemail.com'), true);
  assert.equal(Mail.isAutomated({ 'x-helpdesk-ticket': '4' }, 'hello', 'a@b.c'), true);
  assert.equal(Mail.isAutomated({}, 'Printer', 'a@b.c'), false);
});

test('address lists', () => {
  const list = Mail.parseAddressList('"Doe, Jane" <Jane@Example.com>, bob@x.org, Carl <carl@y.org>, not-an-address');
  assert.deepEqual(JSON.parse(JSON.stringify(list)), [
    { email: 'jane@example.com', name: 'Doe, Jane' },
    { email: 'bob@x.org', name: '' },
    { email: 'carl@y.org', name: 'Carl' },
  ]);
  assert.equal(Mail.parseAddressList('=?UTF-8?B?SsO8cmdlbg==?= <j@x.de>')[0].name, 'Jürgen');
});

test('Gmail messages are parsed, including charset and attachments', () => {
  const msg = hd.gmail.deliver({
    from: 'Ana <ana@beth-tikvah.org>',
    subject: 'Café printer',
    text: 'Le café est prêt',
    charset: 'ISO-8859-1',
    attachments: [
      { filename: 'log.txt', mimeType: 'text/plain', content: 'hello' },
      { filename: 'logo.png', mimeType: 'image/png', content: 'x', inline: true },
    ],
  });
  const p = Mail.parseGmailMessage(msg);
  assert.equal(p.from.email, 'ana@beth-tikvah.org');
  assert.equal(p.text, 'Le café est prêt');
  assert.equal(p.attachments.length, 2);
  assert.equal(p.attachments[0].filename, 'log.txt');
  assert.equal(p.attachments[1].inline, true);
  const htmlOnly = Mail.parseGmailMessage({ id: 'h', payload: { mimeType: 'text/html', headers: [{ name: 'From', value: 'a@b.c' }], body: { data: Buffer.from('<p>Hi&nbsp;there</p><p>Line 2</p>').toString('base64url') } } });
  assert.equal(htmlOnly.text, 'Hi there\nLine 2');
});

test('MIME is built with encoded headers, threading and attachments', () => {
  const raw = Mail.buildMime({
    from: 'helpdesk@beth-tikvah.org',
    fromName: 'Beth Tikvah IT Help Desk',
    to: ['a@b.c'],
    cc: ['d@e.f'],
    subject: 'Re: [#5] Résumé printer',
    text: 'Hello ✓',
    inReplyTo: '<x@y>',
    references: ['<w@y>', '<x@y>'],
    headers: { 'X-Helpdesk-Ticket': '5' },
    attachments: [{ name: 'a.txt', mimeType: 'text/plain', base64: Buffer.from('file body').toString('base64') }],
  });
  const m = parseMime(raw);
  assert.equal(m.subject, 'Re: [#5] Résumé printer');
  assert.equal(m.headers['in-reply-to'], '<x@y>');
  assert.equal(m.headers.references, '<w@y> <x@y>');
  assert.equal(m.headers.from, '"Beth Tikvah IT Help Desk" <helpdesk@beth-tikvah.org>');
  assert.equal(m.text, 'Hello ✓');
  assert.equal(m.attachments[0].filename, 'a.txt');
  assert.equal(m.attachments[0].content.toString(), 'file body');
  assert.ok(!/\n[^\r]/.test(raw.replace(/\r\n/g, '')), 'uses CRLF line endings');
});

test('Gmail data may arrive as a byte array instead of base64url', () => {
  const bytes = Array.from(Buffer.from('Grüße', 'utf8'), (b) => (b > 127 ? b - 256 : b));
  assert.equal(Mail.decodeBody(bytes, 'UTF-8'), 'Grüße');
  assert.equal(Mail.decodeBody(Buffer.from('Grüße').toString('base64url'), 'UTF-8'), 'Grüße');
  assert.equal(Mail.decodeBody('', 'UTF-8'), '');
  assert.deepEqual([...Mail.bytesOf([1, -2])], [1, -2]);
});

test('rules limited to requesters', () => {
  const r = rule({ name: 'vip', requesterEmails: ['Rabbi@x.org'], keywords: [] });
  assert.equal(Rules.evaluate(r, 'anything', '', 'rabbi@x.org').matched, true);
  assert.equal(Rules.evaluate(r, 'anything', '', 'other@x.org').matched, false);
  const both = rule({ name: 'vip-print', requesterEmails: ['rabbi@x.org'], keywords: ['printer'] });
  assert.equal(Rules.evaluate(both, 'printer', '', 'rabbi@x.org').matched, true);
  assert.equal(Rules.evaluate(both, 'email', '', 'rabbi@x.org').matched, false);
  const out = Rules.run([rule({ name: 'a', requesterEmails: ['rabbi@x.org'], slaFirstResponseHours: 1, slaResolutionHours: null }), rule({ name: 'b', keywords: ['x'], slaFirstResponseHours: 5 })], 'x', '', 'rabbi@x.org');
  assert.equal(out.sla.firstResponseHours, 1);
  assert.equal(out.sla.resolutionHours, null);
  assert.equal(out.sla.rule, 'a');
});
