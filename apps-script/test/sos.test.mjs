import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk } from './fakes.mjs';

const MAILBOX = 'helpdesk@beth-tikvah.org';
const ADMIN = 'max.thalhammer@beth-tikvah.org';
const AGENT = 'david.levi@beth-tikvah.org';
const ANA = 'ana@beth-tikvah.org';

test('Splashtop SOS button: on by default for staff, configurable, logged', () => {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.as(ADMIN);
  hd.api('saveUser', { email: AGENT, role: 'AGENT' });
  hd.as(AGENT);
  const sos = hd.api('bootstrap').sos;
  assert.equal(sos.url, 'https://sos.splashtop.com');
  assert.match(sos.message, /\{link\}/);
  assert.match(sos.message, /9-digit code/);
  hd.as(ANA);
  assert.equal(hd.api('bootstrap').sos, null, 'requesters never see it');
  const t = hd.api('createTicket', { subject: 'Screen frozen', description: 'x' });
  assert.throws(() => hd.api('logSos', { ticketId: t.id }));
  hd.as(AGENT);
  hd.api('logSos', { ticketId: t.id });
  assert.ok(hd.api('getTicket', { id: t.id }).events.some((e) => e.type === 'remote_sos'));
  hd.as(ADMIN);
  hd.api('saveSettings', { sosUrl: 'https://my.splashtop.com/sos/custom', sosMessage: 'Hi {name}, open {link}' });
  assert.deepEqual({ ...hd.api('bootstrap').sos }, { url: 'https://my.splashtop.com/sos/custom', message: 'Hi {name}, open {link}' });
  assert.throws(() => hd.api('saveSettings', { sosUrl: 'sos.splashtop.com' }), /https/);
  hd.api('saveSettings', { sosEnabled: false });
  assert.equal(hd.api('bootstrap').sos, null);
});
