/**
 * Beth Tikvah Congregation Technology Help Desk on Google Apps Script.
 *
 * Deploy as a web app from the help desk account (helpdesk@beth-tikvah.org):
 *   Execute as: Me · Who has access: Anyone within beth-tikvah.org
 * Then run setup() once from the editor. See apps-script/README.md.
 */

/** People who are always administrators (more can be added on the Users page). */
const SETUP_ADMINS = ['max.thalhammer@beth-tikvah.org'];

/**
 * The help desk's email address. Leave '' if the script runs in the help desk mailbox itself.
 * When the script runs in another account (e.g. a shared apps account), this address must be an alias
 * of that account (or forward to it), and be listed under Gmail "Send mail as". See README.
 */
const HELPDESK_ADDRESS = 'helpdesk@beth-tikvah.org';

/** Web app entry point: the help desk UI, plus `?api=session` for the Chrome extension. */
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.api === 'session') return Web.json(Web.session());
  const s = Settings.get();
  const tpl = HtmlService.createTemplateFromFile('Index');
  // Pass through simple URL parameters (page, id, view, filters) so links and reloads land on the right page.
  const initial = {};
  for (const k of Object.keys(p)) if (/^[a-zA-Z]{1,20}$/.test(k) && /^[\w@.+\- ]{0,200}$/.test(String(p[k]))) initial[k] = String(p[k]);
  tpl.initial = JSON.stringify(initial).replace(/</g, '\\u003c');
  return tpl
    .evaluate()
    .setTitle(s.helpdeskName)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setFaviconUrl('https://www.gstatic.com/images/icons/material/system/2x/support_agent_black_48dp.png');
}

/** JSON API for the Chrome extension: {method, args, token}. */
function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (err) {
    return Web.json({ ok: false, error: 'Invalid request' });
  }
  try {
    const email = Users.normalize(Session.getActiveUser().getEmail());
    if (!email || !Web.checkToken(email, body.token)) return Web.json({ ok: false, error: 'Session expired. Reopen the extension.', code: 401 });
    return Web.json({ ok: true, data: Api.dispatch(String(body.method || ''), body.args || {}) });
  } catch (err) {
    return Web.json({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/** Called by the web page through google.script.run. */
function apiCall(method, args) {
  return Api.dispatch(method, args);
}

/** Lets Index.html include the other HTML files. */
function include(name) {
  if (['Styles', 'App'].indexOf(name) < 0) throw new Error('Unknown file');
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/** Time-driven trigger (every minute): turn new email into tickets. */
function processInbox() {
  const res = Inbound.run();
  if (res.processed) console.log('Mail: ' + JSON.stringify(res));
  return res;
}

/** Time-driven trigger (hourly): auto-close resolved tickets and send SLA reminders. */
function hourlyMaintenance() {
  return Db.withLock(() => Maintenance.run());
}

/**
 * One-time setup. Run from the Apps Script editor while signed in as the help desk account.
 * Creates the data spreadsheet, attachments folder, Gmail labels, sample data and triggers.
 * Safe to run again after updates (it only adds what is missing).
 */
function setup() {
  Web.requireOwner();
  const props = PropertiesService.getScriptProperties();
  let ssId = props.getProperty('SPREADSHEET_ID');
  if (!ssId) {
    const ss = SpreadsheetApp.create('Helpdesk Data');
    ssId = ss.getId();
    props.setProperty('SPREADSHEET_ID', ssId);
  }
  const ss = SpreadsheetApp.openById(ssId);
  Db._ss = ss;
  Db.ensureSchema(ss);
  const stray = ss.getSheetByName('Sheet1');
  if (stray && ss.getSheets().length > 1) ss.deleteSheet(stray);

  if (!props.getProperty('ATTACHMENTS_FOLDER_ID')) props.setProperty('ATTACHMENTS_FOLDER_ID', DriveApp.createFolder('Helpdesk Attachments').getId());
  if (!props.getProperty('API_SECRET')) props.setProperty('API_SECRET', Utilities.getUuid() + Utilities.getUuid());

  const s = Settings.get();
  // Earlier versions saved the old name; switch to the current default unless it was customised.
  const renamed = {};
  if (s.helpdeskName === 'Beth Tikvah IT Help Desk') renamed.helpdeskName = Settings.defaults().helpdeskName;
  if (s.mailFromName === 'Beth Tikvah IT Help Desk') renamed.mailFromName = Settings.defaults().mailFromName;
  if (Object.keys(renamed).length) Settings.save(renamed);
  const admins = s.bootstrapAdmins.slice();
  for (const a of SETUP_ADMINS) if (admins.indexOf(a.toLowerCase()) < 0) admins.push(a.toLowerCase());
  const first = {};
  if (!Settings.get().helpdeskAddress && HELPDESK_ADDRESS) first.helpdeskAddress = HELPDESK_ADDRESS;
  if (!Settings.get().mailStartDate) first.mailStartDate = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy/MM/dd');
  Settings.save(Object.assign({ bootstrapAdmins: admins }, first));

  Db.withLock(() => {
    if (!props.getProperty('seeded')) {
      Seed.run();
      props.setProperty('seeded', 'true');
    }
    for (const a of Settings.get().bootstrapAdmins) Db.table('Users').update(Users.findOrCreate(a).email, { role: 'ADMIN' });
  });

  Inbound.labelId(Settings.get().processedLabel);

  const handlers = ['processInbox', 'hourlyMaintenance'];
  for (const t of ScriptApp.getProjectTriggers()) if (handlers.indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger('processInbox').timeBased().everyMinutes(1).create();
  ScriptApp.newTrigger('hourlyMaintenance').timeBased().everyHours(1).create();

  console.log('Help desk data: ' + ss.getUrl());
  console.log('Help desk address: ' + Settings.mailbox() + ' (script account: ' + Settings.scriptAccount() + ')');
  const sendAs = Outbound.sendAsStatus();
  if (sendAs === 'missing' || sendAs === 'pending')
    console.warn('WARNING: ' + Settings.scriptAccount() + ' cannot send as ' + Settings.mailbox() + ' yet (' + sendAs + '). Add it under Gmail → Settings → Accounts → Send mail as, then confirm the verification email.');
  console.log('Web app: ' + (ScriptApp.getService().getUrl() || '(deploy the web app, then open it)'));
  return { spreadsheet: ss.getUrl(), mailbox: Settings.mailbox() };
}

/** Stop checking mail (removes the triggers). Run setup() to turn it back on. */
function pauseMailProcessing() {
  Web.requireOwner();
  for (const t of ScriptApp.getProjectTriggers()) if (t.getHandlerFunction() === 'processInbox') ScriptApp.deleteTrigger(t);
}

const Web = {
  json(obj) {
    return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
  },

  token(email) {
    const secret = PropertiesService.getScriptProperties().getProperty('API_SECRET');
    if (!secret) throw new Error('Run setup() first.');
    return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(email, secret)).replace(/=+$/, '');
  },

  checkToken(email, token) {
    if (!token) return false;
    const expected = Web.token(email);
    if (expected.length !== String(token).length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ String(token).charCodeAt(i);
    return diff === 0;
  },

  session() {
    try {
      const user = Users.current();
      return { ok: true, data: Object.assign(Api.me(user), { token: Web.token(user.email) }) };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err), code: 401 };
    }
  },

  /** Admin-only functions must be run by the help desk account itself (e.g. from the editor). */
  requireOwner() {
    const active = Users.normalize(Session.getActiveUser().getEmail());
    if (active && active !== Users.normalize(Session.getEffectiveUser().getEmail())) throw new Error('Only the help desk account can run this.');
  },
};

const Maintenance = {
  run() {
    const s = Settings.get();
    const now = new Date();
    let closed = 0;
    let reminded = 0;
    if (s.autoCloseDays) {
      const cutoff = new Date(now.getTime() - s.autoCloseDays * 86400000).toISOString();
      for (const t of Db.table('Tickets').filter((x) => x.status === 'RESOLVED' && x.resolvedAt && x.resolvedAt < cutoff)) {
        Db.table('Tickets').update(t.id, { status: 'CLOSED', closedAt: now.toISOString(), updatedAt: now.toISOString() });
        Tickets.logEvent(t.id, '', 'status', { from: 'RESOLVED', to: 'CLOSED', reason: 'auto-close' });
        closed++;
      }
    }
    const iso = now.toISOString();
    for (const t of Db.table('Tickets').filter((x) => !x.slaNotified && Tickets.overdue(x, iso))) {
      Notify.safe(() => Notify.agents(t, 'sla', 'This ticket is past its ' + (t.firstResponseAt ? 'resolution' : 'first response') + ' target.\n\n' + t.description, ''));
      Db.table('Tickets').update(t.id, { slaNotified: true });
      Tickets.logEvent(t.id, '', 'sla_overdue', {});
      reminded++;
    }
    // keep the mail log from growing forever
    const log = Db.table('MailLog');
    const old = new Date(now.getTime() - 90 * 86400000).toISOString();
    const stale = log.filter((r) => r.at < old);
    if (stale.length > 200) {
      const sh = log.sheet();
      stale
        .map((r) => r._row)
        .sort((a, b) => b - a)
        .forEach((row) => sh.deleteRow(row));
      Db.reset();
    }
    return { closed, reminded };
  },
};

const Seed = {
  run() {
    const cats = ['Hardware', 'Software', 'Network & Wi-Fi', 'Accounts & Passwords', 'Printing', 'Phones', 'Email', 'Other'];
    const catId = {};
    cats.forEach((name, i) => {
      const id = Db.newId();
      catId[name] = id;
      Db.table('Categories').insert({ id, name, position: i + 1 });
    });
    const teamId = Db.newId();
    Db.table('Teams').insert({ id: teamId, name: 'IT Support', strategy: 'ROUND_ROBIN', members: [], lastAssigned: '', notifyEmail: '' });
    Settings.save({ defaultTeamId: teamId });
    const rules = [
      { name: 'Urgent wording', keywords: ['urgent', 'asap', 'emergency', 'is down', 'not working at all'], setPriority: 'URGENT', addTags: ['urgent'] },
      { name: 'Printers & copiers', keywords: ['print*', 'toner', 'copier', 'scanner', 'scan*'], assignTeamId: teamId, setCategoryId: catId['Printing'] },
      { name: 'Passwords & sign-in', keywords: ['password', 'locked out', 'sign in', 'log in', 'login', 'MFA', '2FA', 'two-step'], assignTeamId: teamId, setCategoryId: catId['Accounts & Passwords'], setPriority: 'HIGH' },
      { name: 'Network & Wi-Fi', keywords: ['wifi', 'wi-fi', 'internet', 'network', 'vpn', 'router'], assignTeamId: teamId, setCategoryId: catId['Network & Wi-Fi'] },
      { name: 'Email problems', keywords: ['gmail', 'email', 'e-mail', 'spam', 'phishing'], assignTeamId: teamId, setCategoryId: catId['Email'], addTags: ['email'] },
      { name: 'Phones', keywords: ['phone', 'voicemail', 'dial tone', 'handset'], assignTeamId: teamId, setCategoryId: catId['Phones'] },
    ];
    rules.forEach((r, i) =>
      Db.table('Rules').insert({
        id: Db.newId(),
        name: r.name,
        enabled: true,
        position: i + 1,
        matchField: 'BOTH',
        matchMode: 'ANY',
        keywords: r.keywords,
        excludeKeywords: [],
        wholeWord: true,
        assignTeamId: r.assignTeamId || '',
        assignAgentEmail: '',
        setPriority: r.setPriority || '',
        setCategoryId: r.setCategoryId || '',
        addTags: r.addTags || [],
        stopProcessing: false,
        hitCount: 0,
      }),
    );
    Db.table('Canned').insert({
      id: Db.newId(),
      title: 'Restart first',
      body: 'Could you please restart the computer and let us know if the problem is still happening? Restarting fixes a surprising number of issues.',
      createdBy: '',
    });
    Db.table('Canned').insert({
      id: Db.newId(),
      title: 'Resolved — anything else?',
      body: "We've made the change on our side and this should be working now. If anything is still wrong, just reply to this email and we'll take another look.",
      createdBy: '',
    });
  },
};
