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

test('richer controls: sections hide their questions, Other answers, limits, new types', () => {
  const hd = setup();
  const c = (field, op, value) => ({ match: 'all', when: [{ field, op, value: value || '' }] });
  const { saved } = hd.api('saveRequestType', {
    name: 'Event tech',
    fields: [
      { label: 'Event name', type: 'text', required: true, maxLength: 20 },
      { label: 'Location', type: 'radio', options: 'Sanctuary\nSocial hall', allowOther: true, required: true },
      { label: 'Needs livestream', type: 'yesno', required: true },
      { label: 'Livestream', type: 'heading', showIf: c('needs_livestream', 'equals', 'Yes') },
      { label: 'About streaming', type: 'paragraph', help: 'We use YouTube.' },
      { label: 'Stream link', type: 'url', required: true },
      { label: 'Contact phone', type: 'phone', required: true },
      { label: 'Logistics', type: 'heading' },
      { label: 'Event date', type: 'date', required: true, min: 'today' },
      { label: 'Start time', type: 'time' },
      { label: 'Guests', type: 'number', min: '1', max: '500', width: 'half' },
      { label: 'Extras', type: 'multiselect', options: 'Mic\nProjector', allowOther: true },
    ],
    tasks: [{ title: 'Set up stream for {event_name}', condition: c('needs_livestream', 'equals', 'Yes') }],
  });
  assert.equal(saved.fields.find((f) => f.key === 'guests').width, 'half');
  assert.throws(() => hd.api('saveRequestType', { name: 'x', fields: [{ label: 'A', type: 'heading' }, { label: 'B', type: 'text', showIf: c('a', 'isSet') }] }), /later or doesn’t exist/, 'sections can’t be a condition');
  assert.throws(() => hd.api('saveRequestType', { name: 'x', fields: [{ label: 'D', type: 'date', min: 'tomorrow' }] }), /yyyy-mm-dd/);

  hd.as(ANA);
  const base = { event_name: 'Gala', location: 'Rooftop', event_date: isoIn(5), extras: ['Mic', 'Fog machine'] };
  // section off → its required questions aren't required, and their answers are dropped
  let t = hd.api('submitRequest', { typeId: saved.id, answers: { ...base, needs_livestream: 'No', stream_link: 'not a url', contact_phone: 'x' } });
  hd.as(ADMIN);
  let d = hd.api('getTicket', { id: t.id });
  const val = (l) => (d.request.rows.find((r) => r.label === l) || {}).value;
  assert.equal(val('Location'), 'Rooftop', 'Other answer kept');
  assert.equal(val('Extras'), 'Mic, Fog machine');
  assert.equal(val('Stream link'), undefined);
  assert.equal(d.tasks.length, 0);
  assert.doesNotMatch(d.description, /Livestream —/);
  // section on → its questions are required and validated
  hd.as(ANA);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...base, needs_livestream: 'Yes' } }), /Stream link/);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...base, needs_livestream: 'Yes', stream_link: 'youtube', contact_phone: '555-1234' } }), /web address/);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...base, needs_livestream: 'Yes', stream_link: 'https://y.tube/x', contact_phone: 'call me' } }), /phone/);
  const ok = { ...base, needs_livestream: 'Yes', stream_link: 'https://y.tube/x', contact_phone: '(555) 123-4567' };
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...ok, needs_livestream: 'Maybe' } }), /yes or no/);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...ok, event_date: isoIn(-2) } }), /past/);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...ok, guests: '900' } }), /at most 500/);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...ok, event_name: 'A'.repeat(30) } }), /at most 20 characters/);
  assert.throws(() => hd.api('submitRequest', { typeId: saved.id, answers: { ...ok, start_time: '7pm' } }), /time/);
  t = hd.api('submitRequest', { typeId: saved.id, answers: { ...ok, start_time: '19:30', guests: '120' } });
  hd.as(ADMIN);
  d = hd.api('getTicket', { id: t.id });
  assert.deepEqual(d.tasks.map((x) => x.title), ['Set up stream for Gala']);
  assert.match(d.description, /— Livestream —/);
  assert.doesNotMatch(d.description, /We use YouTube/, 'info text is not an answer');
});

test('answer codes in the subject, description, tags, CC and rules; personal email CC’d', () => {
  const hd = setup();
  const c = (field, op, value) => ({ match: 'all', when: [{ field, op, value: value || '' }] });
  assert.throws(() => hd.api('saveRequestType', { name: 'x', fields: [{ label: 'Name', type: 'text' }], tags: 'dept-{nope}' }), /Tags: \{nope\} isn’t an answer code/);
  assert.throws(() => hd.api('saveRequestType', { name: 'x', fields: [{ label: 'Name', type: 'text' }], watchers: 'not-an-email' }), /Not a valid email/);
  const { saved } = hd.api('saveRequestType', {
    name: 'Onboarding',
    fields: [
      { label: 'Full name', type: 'text', required: true },
      { label: 'Department', type: 'select', options: 'Early Childhood\nFinance' },
      { label: 'Needs', type: 'multiselect', options: 'Laptop\nPhone' },
      { label: 'Manager email', type: 'email' },
      { label: 'Personal email', type: 'email', ccTicket: true },
    ],
    subjectTemplate: '{form_name}: {full_name}',
    descriptionTemplate: 'New hire {full_name} for {department}, asked by {submitter_name} ({submitter_email}).\n\n{answers}',
    tags: 'onboarding, dept-{department}, {needs}',
    watchers: 'hr@beth-tikvah.org, {manager_email}',
    rules: [{ name: 'Finance', condition: c('department', 'equals', 'Finance'), addTags: 'needs-{needs}', addWatchers: 'cfo@beth-tikvah.org' }],
  });
  assert.equal(saved.fields.find((f) => f.key === 'personal_email').ccTicket, true);
  hd.as(VP);
  const t = hd.api('submitRequest', { typeId: saved.id, answers: { full_name: 'Dana Roth', department: 'Finance', needs: ['Laptop', 'Phone'], manager_email: 'Boss@beth-tikvah.org', personal_email: 'dana@gmail.com' } });
  assert.equal(t.subject, 'Onboarding: Dana Roth');
  assert.deepEqual(t.tags.slice().sort(), ['dept-finance', 'laptop', 'needs-laptop', 'onboarding', 'phone'].sort());
  assert.deepEqual(t.watchers.slice().sort(), ['boss@beth-tikvah.org', 'cfo@beth-tikvah.org', 'dana@gmail.com', 'hr@beth-tikvah.org']);
  hd.as(ADMIN);
  const d = hd.api('getTicket', { id: t.id });
  assert.match(d.description, /^New hire Dana Roth for Finance, asked by .* \(vp@beth-tikvah\.org\)\.\n\nFull name: Dana Roth\nDepartment: Finance/);
  // the example access request CCs the personal email too
  const hd2 = setup();
  const ex = hd2.api('adminRequestTypes')[0];
  hd2.as(VP);
  const t2 = hd2.api('submitRequest', { typeId: ex.id, answers: { first_name: 'Noa', last_name: 'Katz', role: 'Staff', start_date: isoIn(10), personal_email: 'Noa@Gmail.com', access_needed: ['Laptop or computer'], laptop: 'New' } });
  assert.deepEqual(t2.watchers, ['noa@gmail.com']);
  hd2.as(AGENT);
  assert.ok(hd2.api('getTicket', { id: t2.id }).tasks.some((x) => x.title === 'Prepare laptop (New)'), 'laptop code fixed');
});

test('the example form saved before this update gets the personal-email CC and its laptop code repaired', () => {
  const hd = setup();
  const ex = hd.api('adminRequestTypes')[0];
  // make it look like the copy saved by the earlier version
  const old = JSON.parse(JSON.stringify(ex));
  const pe = old.fields.find((f) => f.key === 'personal_email');
  delete pe.ccTicket;
  pe.help = 'Where we send their sign-in details.';
  old.fields.find((f) => f.key === 'laptop').key = 'new_laptop_or_reuse_an_existin';
  old.fields.forEach((f) => f.showIf && f.showIf.when.forEach((c) => c.field === 'laptop' && (c.field = 'new_laptop_or_reuse_an_existin')));
  old.tasks.forEach((t) => (t.title = t.title.replace('{laptop}', '{new_laptop_or_reuse_an_existing_one}')));
  hd.g('Db.table("RequestTypes").update(' + JSON.stringify(ex.id) + ', ' + JSON.stringify({ fields: old.fields, tasks: old.tasks }) + ')');
  for (const k of ['REQUEST_TYPES_CC_MIGRATED', 'REQUEST_TYPES_CODES_REPAIRED']) hd.props.delete(k);
  hd.as(VP);
  const t = hd.api('submitRequest', { typeId: ex.id, answers: { first_name: 'Noa', last_name: 'Katz', role: 'Staff', start_date: isoIn(10), personal_email: 'noa@gmail.com', access_needed: ['Laptop or computer'], new_laptop_or_reuse_an_existin: 'Reuse existing' } });
  assert.deepEqual(t.watchers, ['noa@gmail.com']);
  hd.as(ADMIN);
  const after = hd.api('adminRequestTypes')[0];
  assert.equal(after.fields.find((f) => f.key === 'personal_email').ccTicket, true);
  assert.match(after.fields.find((f) => f.key === 'personal_email').help, /CC’d/);
  assert.ok(after.tasks.some((x) => x.title === 'Prepare laptop ({new_laptop_or_reuse_an_existin})'));
  assert.ok(hd.api('getTicket', { id: t.id }).tasks.some((x) => x.title === 'Prepare laptop (Reuse existing)'));
});
