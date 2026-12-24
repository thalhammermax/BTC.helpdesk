import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHelpdesk } from './fakes.mjs';

const MAILBOX = 'helpdesk@beth-tikvah.org';
const ADMIN = 'max.thalhammer@beth-tikvah.org';
const AGENT = 'david.levi@beth-tikvah.org';
const VP = 'vp@beth-tikvah.org';
const ANA = 'ana@beth-tikvah.org';

function setup() {
  const hd = loadHelpdesk({ mailbox: MAILBOX, user: MAILBOX });
  hd.ctx.setup();
  hd.as(ADMIN);
  hd.api('saveUser', { email: AGENT, role: 'AGENT' });
  return hd;
}
const isoIn = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);

test('the example access request: conditional fields, rules, tasks', () => {
  const hd = setup();
  const types = hd.api('adminRequestTypes');
  assert.equal(types.length, 1);
  assert.equal(types[0].name, 'Access request (new account)');
  assert.equal(hd.api('adminRequestTypes').length, 1, 'seeded once');

  hd.as(VP);
  const avail = hd.api('requestTypes');
  assert.equal(avail.length, 1);
  assert.equal(avail[0].rules, undefined, 'rules and tasks are not sent to the portal');
  assert.equal(avail[0].tasks, undefined);
  const typeId = avail[0].id;

  // missing a required, visible field
  assert.throws(() => hd.api('submitRequest', { typeId, answers: { first_name: 'Noa', last_name: 'Katz', role: 'Staff', start_date: isoIn(10), personal_email: 'noa@gmail.com', access_needed: ['Shared drives'] } }), /Which shared drives/);
  // hidden fields are dropped even if sent
  const t = hd.api('submitRequest', {
    typeId,
    answers: {
      first_name: 'Noa', last_name: 'Katz', role: 'Contractor', start_date: isoIn(2), end_date: isoIn(90), personal_email: 'noa@gmail.com',
      access_needed: ['Google account (email)', 'Shared drives', 'Not an option'], which_shared_drives: 'Education, Events',
      which_doors_hours: 'should be dropped',
    },
  });
  assert.match(t.subject, /^Access request: Noa Katz \(starts /);
  assert.equal(t.priority, 'HIGH', 'starts within 3 days');
  assert.equal(t.requesterEmail, VP, 'the submitter follows the ticket');
  assert.ok(t.tags.includes('contractor') && t.tags.includes('urgent-start') && t.tags.includes('access-request'));
  assert.ok(!t.tags.includes('email'), 'keyword rules do not run on form answers');
  assert.equal(t.categoryId, '', 'nor set a category');
  assert.ok(t.teamId, 'goes to the default team');
  assert.equal(t.tasksTotal, 5);

  hd.as(AGENT);
  const d = hd.api('getTicket', { id: t.id });
  assert.deepEqual(d.tasks.map((x) => x.title), [
    'Create Google account for Noa Katz',
    'Add Noa to the right Google groups',
    'Share drives: Education, Events',
    'Set access end date (' + d.request.rows.find((r) => r.label === 'End date').value + ')',
    'Send sign-in details to noa@gmail.com (use a password link)',
  ]);
  assert.ok(!d.request.rows.some((r) => r.label.startsWith('Which doors')), 'hidden answer not kept');
  assert.equal(d.request.rows.find((r) => r.label === 'Access needed').value, 'Google account (email), Shared drives');
  assert.match(d.description, /Personal email: noa@gmail.com/);

  // tasks: tick, add, assign, remove; requester sees progress only
  let out = hd.api('updateTask', { id: d.tasks[0].id, done: true });
  assert.equal(out.tasks[0].done, true);
  assert.equal(out.tasks[0].doneBy, AGENT);
  out = hd.api('addTask', { ticketId: t.id, title: 'Order name badge', assigneeEmail: ADMIN });
  assert.equal(out.tasks.at(-1).assigneeEmail, ADMIN);
  out = hd.api('deleteTask', { id: out.tasks.at(-1).id });
  assert.equal(out.tasks.length, 5);
  assert.ok(out.events.some((e) => e.type === 'task_done'));
  hd.as(VP);
  const mine = hd.api('getTicket', { id: t.id });
  assert.deepEqual([...mine.tasks], []);
  assert.deepEqual({ ...mine.taskSummary }, { total: 5, done: 1 });
  assert.throws(() => hd.api('updateTask', { id: d.tasks[1].id, done: true }), /administrators|agents|staff|permission/i);
});

test('custom type: audience, rules set team/assignee/cc, auto-resolve when tasks are done', () => {
  const hd = setup();
  hd.api('adminRequestTypes');
  const team = hd.api('listTeams')[0];
  const { saved } = hd.api('saveRequestType', {
    name: 'Equipment loan',
    audience: '@beth-tikvah.org',
    autoResolve: true,
    watchers: 'office@beth-tikvah.org',
    fields: [
      { label: 'Item', type: 'select', options: 'Projector\nLaptop', required: true },
      { label: 'Days', type: 'number', required: true },
      { label: 'Needs cables', type: 'checkbox', showIf: { match: 'all', when: [{ field: 'item', op: 'equals', value: 'Projector' }] } },
    ],
    rules: [
      { name: 'Long loan', condition: { match: 'all', when: [{ field: 'days', op: 'greaterThan', value: '7' }] }, setTeamId: team.id, setAssignee: AGENT, addWatchers: 'finance@beth-tikvah.org' },
    ],
    tasks: [{ title: 'Pack the {item}' }, { title: 'Pack cables', condition: { match: 'all', when: [{ field: 'needs_cables', op: 'isSet' }] } }],
  });
  assert.deepEqual(saved.fields.map((f) => f.key), ['item', 'days', 'needs_cables']);
  // a condition on a later field is refused
  assert.throws(() => hd.api('saveRequestType', { name: 'Bad', fields: [{ label: 'A', type: 'text', showIf: { when: [{ field: 'b', op: 'isSet' }] } }, { label: 'B', type: 'text' }] }), /later/);

  hd.as('someone@gmail.com');
  assert.ok(!hd.api('requestTypes').some((x) => x.name === 'Equipment loan'), 'outsiders don’t see it');
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { item: 'Laptop', days: '2' } }), /can’t submit/);

  hd.as(ANA);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { item: 'Laptop', days: 'lots' } }), /number/);
  const t = hd.api('submitRequest', { typeId: saved.id, answers: { item: 'Projector', days: '10', needs_cables: true } });
  assert.equal(t.assigneeEmail, AGENT);
  assert.equal(t.teamId, team.id);
  assert.deepEqual([...t.watchers].sort(), ['finance@beth-tikvah.org', 'office@beth-tikvah.org']);
  hd.as(AGENT);
  let d = hd.api('getTicket', { id: t.id });
  assert.deepEqual(d.tasks.map((x) => x.title), ['Pack the Projector', 'Pack cables']);
  hd.api('updateTask', { id: d.tasks[0].id, done: true });
  assert.notEqual(hd.api('getTicket', { id: t.id }).ticket.status, 'RESOLVED');
  d = hd.api('updateTask', { id: d.tasks[1].id, done: true });
  assert.equal(d.ticket.status, 'RESOLVED', 'all tasks done → resolved');

  // disabled types disappear from the portal
  hd.as(ADMIN);
  hd.api('saveRequestType', Object.assign({}, saved, { enabled: false }));
  hd.as(ANA);
  assert.ok(!hd.api('requestTypes').some((x) => x.name === 'Equipment loan'));
});
