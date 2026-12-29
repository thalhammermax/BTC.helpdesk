/**
 * Beth Tikvah Congregation Technology Help Desk on Google Apps Script.
 *
 * Deploy as a web app from the help desk account (helpdesk@beth-tikvah.org):
 *   Execute as: Me · Who has access: Anyone within beth-tikvah.org
 * Then run setup() once from the editor. See apps-script/README.md.
 */

/**
 * Owners: top-level admins. Besides everything admins can do, owners use the System page to run
 * setup/repair, pause mail, add other owners, and give themselves edit access to the code and data,
 * all while signed in as themselves (the web app does the work as the help desk account).
 * More owners can be added on the System page; this list is always included.
 */
const SETUP_OWNERS = ['max.thalhammer@beth-tikvah.org'];

/**
 * The account the script runs in, whose mailbox receives tickets and sends replies.
 * setup() and the mail triggers refuse to run as any other account (e.g. an owner who opened
 * the script editor), so mail is never read or sent from the wrong Gmail.
 */
const HELPDESK_ADDRESS = 'helpdesk@beth-tikvah.org';

/** The web app deployment open to anyone, used only for ticket links in requester emails (see Links). */
const PUBLIC_WEB_APP_URL = 'https://script.google.com/macros/s/AKfycbzQS9pmYxCCa7fKQMqxOUUeQvhgaiBZ5vM_MBTfo5A2pbpA_vy6hOsUedehhVVGn3s/exec';

/** Web app entry point: the help desk UI, plus `?api=session` for the Chrome extension. */
function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.api === 'session') return Web.json(Web.session());
  // Ticket links in requester emails: ?t=<id>.<signature>. Opens without signing in.
  if (p.t) p.t = Links.verify(p.t) ? String(p.t) : 'invalid';
  const s = Settings.get();
  const tpl = HtmlService.createTemplateFromFile('Index');
  // Pass through simple URL parameters (page, id, view, filters) so links and reloads land on the right page.
  const initial = {};
  for (const k of Object.keys(p)) if (/^[a-zA-Z]{1,20}$/.test(k) && /^[\w@.+\- ]{0,200}$/.test(String(p[k]))) initial[k] = String(p[k]);
  if (p.t) {
    for (const k of Object.keys(initial)) if (k !== 't') delete initial[k];
  }
  tpl.initial = JSON.stringify(initial).replace(/</g, '\\u003c');
  return tpl
    .evaluate()
    .setTitle(s.helpdeskName)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover')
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

/** The ticket-link page (no sign-in): only that ticket, as its requester. */
function linkCall(token, method, args) {
  return Links.dispatch(token, method, args);
}

/** Lets Index.html include the other HTML files. */
function include(name) {
  if (['Styles', 'App'].indexOf(name) < 0) throw new Error('Unknown file');
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

/** Time-driven trigger (every minute): turn new email into tickets. */
function processInbox() {
  if (!Web.runningAsScriptAccount()) return { skipped: 'wrong account' };
  const res = Inbound.run();
  if (res.processed) console.log('Mail: ' + JSON.stringify(res));
  return res;
}

/** Time-driven trigger (hourly): auto-close resolved tickets and send SLA reminders. */
function hourlyMaintenance() {
  if (!Web.runningAsScriptAccount()) return { skipped: 'wrong account' };
  return Db.withLock(() => Maintenance.run());
}

/**
 * One-time setup. Run from the Apps Script editor while signed in as the help desk account.
 * Creates the data spreadsheet, attachments folder, Gmail labels, sample data and triggers.
 * Safe to run again after updates (it only adds what is missing).
 */
function setup() {
  Web.requireScriptAccount();
  const out = Setup.run();
  console.log('Help desk data: ' + out.spreadsheet);
  console.log('Help desk address: ' + out.mailbox + ' (script account: ' + out.scriptAccount + ')');
  if (out.sendAs === 'missing' || out.sendAs === 'pending')
    console.warn('WARNING: ' + out.scriptAccount + ' cannot send as ' + out.mailbox + ' yet (' + out.sendAs + '). Add it under Gmail → Settings → Accounts → Send mail as.');
  console.log('Web app: ' + (ScriptApp.getService().getUrl() || '(deploy the web app, then open it)'));
  return out;
}

/**
 * Run once from the editor (as the help desk account) after an update that needs new permissions,
 * e.g. the Jira import, which connects to Atlassian. It does nothing else.
 */
function authorize() {
  Web.requireScriptAccount();
  UrlFetchApp.getRequest('https://beth-tikvah.atlassian.net/');
  return 'Permissions OK for ' + Settings.scriptAccount();
}

/** Stop checking mail (removes the trigger). Run setup() or use the System page to turn it back on. */
function pauseMailProcessing() {
  Web.requireScriptAccount();
  Setup.setMailProcessing(false);
}

const Setup = {
  /** Create or repair everything: data sheet, folder, labels, owners, sample data and triggers. Idempotent. */
  run() {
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
  for (const a of SETUP_OWNERS) if (admins.indexOf(a.toLowerCase()) < 0) admins.push(a.toLowerCase());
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

  Db.withLock(() => Refs.backfill());
  Inbound.labelId(Settings.get().processedLabel);
  props.setProperty('SCRIPT_ACCOUNT', Settings.scriptAccount());

  for (const t of ScriptApp.getProjectTriggers()) if (t.getHandlerFunction() === 'hourlyMaintenance') ScriptApp.deleteTrigger(t);
  ScriptApp.newTrigger('hourlyMaintenance').timeBased().everyHours(1).create();
  Setup.setMailProcessing(true);
  props.deleteProperty('mailPaused');

  return { spreadsheet: ss.getUrl(), mailbox: Settings.mailbox(), scriptAccount: Settings.scriptAccount(), sendAs: Outbound.sendAsStatus() };
  },

  /** Turn the every-minute mail check on or off. */
  setMailProcessing(on) {
    for (const t of ScriptApp.getProjectTriggers()) if (t.getHandlerFunction() === 'processInbox') ScriptApp.deleteTrigger(t);
    if (on) ScriptApp.newTrigger('processInbox').timeBased().everyMinutes(1).create();
    const props = PropertiesService.getScriptProperties();
    if (on) props.deleteProperty('mailPaused');
    else props.setProperty('mailPaused', 'true');
  },
};

const Web = {
  /** A trigger created by the wrong account (e.g. an owner running setup from the editor) does nothing. */
  runningAsScriptAccount() {
    const expected = PropertiesService.getScriptProperties().getProperty('SCRIPT_ACCOUNT');
    if (expected && Settings.scriptAccount() !== Users.normalize(expected)) {
      console.warn('Trigger running as ' + Settings.scriptAccount() + ' instead of ' + expected + '; skipped. Delete this trigger.');
      return false;
    }
    return true;
  },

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

  /**
   * Functions run from the script editor (setup, pause) must run as the help desk account, never as
   * an owner who has editor access, or they'd create triggers that read the owner's own Gmail.
   * Owners use the System page in the web app instead, which always runs as the help desk account.
   */
  requireScriptAccount() {
    const effective = Settings.scriptAccount();
    const active = Users.normalize(Session.getActiveUser().getEmail());
    if (active && active !== effective) throw new Error('Run this as the help desk account, or use the System page in the help desk web app.');
    const expected = Users.normalize(PropertiesService.getScriptProperties().getProperty('SCRIPT_ACCOUNT') || HELPDESK_ADDRESS);
    if (expected && effective !== expected)
      throw new Error('This script must run as ' + expected + ', but it is running as ' + effective + '. Sign in as ' + expected + ', or use the System page in the help desk web app.');
  },
};

/**
 * Ticket links: each requester email links to its ticket with a signed token, so people outside
 * beth-tikvah.org (who can't sign in) can read their ticket and reply. The token is an HMAC of the
 * ticket id with the API_SECRET script property: unguessable, only good for that one ticket, and it
 * never shows internal notes. Deleting API_SECRET (then running setup) invalidates every link.
 */
const Links = {
  sign(id) {
    const secret = PropertiesService.getScriptProperties().getProperty('API_SECRET') || '';
    const mac = Utilities.computeHmacSha256Signature('ticket-link:' + id, secret);
    return Utilities.base64EncodeWebSafe(mac).replace(/=+$/, '').slice(0, 32);
  },

  token(id) {
    return id + '.' + Links.sign(id);
  },

  /** Ticket id for a valid token, else 0. */
  verify(token) {
    const m = /^(\d{1,9})\.([A-Za-z0-9_-]{32})$/.exec(String(token || ''));
    if (!m) return 0;
    const good = Links.sign(Number(m[1]));
    let diff = good.length ^ m[2].length;
    for (let i = 0; i < good.length; i++) diff |= good.charCodeAt(i) ^ m[2].charCodeAt(i);
    return diff ? 0 : Number(m[1]);
  },

  url(id) {
    return Settings.publicUrl() + '?t=' + Links.token(id);
  },

  METHODS: ['bootstrap', 'getTicket', 'reply', 'getAttachment', 'getThumbnails'],

  dispatch(token, method, args) {
    const id = Links.verify(token);
    if (!id) throw new Error('This ticket link is not valid. Use the latest email about your ticket, or contact the help desk.');
    if (Links.METHODS.indexOf(method) < 0) throw new Error('Not available from a ticket link.');
    args = Object.assign({}, args || {});
    const t = Db.table('Tickets').get(id);
    if (!t) throw new Error('This ticket no longer exists.');
    let target = t;
    for (let i = 0; target.mergedInto && i < 5; i++) target = Db.table('Tickets').get(target.mergedInto) || target;
    if (method === 'getTicket') args.id = target.id;
    if (method === 'reply') args = { ticketId: target.id, body: args.body, files: args.files };
    if (method === 'getAttachment' || method === 'getThumbnails') args.ticketId = target.id;
    // Act as the ticket's requester, with requester rights only (even if that person is staff).
    Users._link = Object.assign(Users.virtual(t.requesterEmail), { name: t.requesterName || Users.nameFromEmail(t.requesterEmail), role: 'REQUESTER', via: 'link' });
    try {
      const out = Api.dispatch(method, args);
      if (method === 'bootstrap') out.link = { ticketId: target.id };
      return out;
    } finally {
      Users._link = null;
    }
  },
};

const Maintenance = {
  PENDING_DEFAULT: 'Hi {name},\n\nWe haven’t heard back from you about “{subject}”. Is there any update, or is everything working now?\n\nJust reply to this email to let us know. If we don’t hear from you in {resolve_days} days, we’ll mark this ticket as resolved (you can always reply to reopen it).',

  /**
   * Pending tickets: after N quiet days, ask the requester for an update (a reply on the ticket, emailed to them).
   * If nothing happens on the ticket for M more days, resolve it. Any activity (a reply, a note, a change)
   * starts the count again; a requester reply moves the ticket back to Open anyway.
   */
  pendingFollowUps(s, now, dry) {
    const out = { asked: 0, resolved: 0, waiting: 0, pending: 0 };
    const props = PropertiesService.getScriptProperties();
    if (!s.pendingReminderDays) {
      if (!dry) props.deleteProperty('PENDING_AUTOMATION_SINCE');
      return out;
    }
    // count from when the automation was switched on, so old pending tickets aren't all chased at once
    let since = props.getProperty('PENDING_AUTOMATION_SINCE');
    if (!since) {
      since = now.toISOString();
      if (!dry) props.setProperty('PENDING_AUTOMATION_SINCE', since);
    }
    const ask = new Date(now.getTime() - s.pendingReminderDays * 86400000).toISOString();
    const give = new Date(now.getTime() - (s.pendingResolveDays || 0) * 86400000).toISOString();
    for (const t of Db.table('Tickets').filter((x) => x.status === 'PENDING')) {
      out.pending++;
      const last = [t.updatedAt || t.createdAt, since].sort().pop();
      const asked = t.followUpAt && t.followUpAt >= last; // nothing has happened since we asked
      if (!asked) {
        if (last >= ask) continue;
        if (!dry) Notify.safe(() => Maintenance.askForUpdate(s, t));
        out.asked++;
      } else if (s.pendingResolveDays && t.followUpAt < give) {
        if (!dry) {
          Tickets.update(t.id, { email: '' }, { status: 'RESOLVED' });
          Tickets.logEvent(t.id, '', 'auto_resolved', { days: s.pendingResolveDays });
        }
        out.resolved++;
      } else out.waiting++;
    }
    return out;
  },

  askForUpdate(s, t) {
    const first = Notify.firstName(t.requesterName || '') || 'there';
    const body = String(s.pendingReminderMessage || Maintenance.PENDING_DEFAULT)
      .replace(/\{name\}/g, first)
      .replace(/\{subject\}/g, t.subject)
      .replace(/\{ticket\}/g, Settings.ref(t.id))
      .replace(/\{resolve_days\}/g, String(s.pendingResolveDays || ''));
    const now = Db.now();
    const from = { email: Settings.mailbox(), name: s.helpdeskName };
    const msg = Db.table('Messages').insert({ id: Db.newId(), ticketId: t.id, createdAt: now, authorEmail: from.email, authorName: from.name, internal: false, channel: 'AUTO', body, emailMessageId: '', attachments: [] });
    // the same instant for both, so "nothing since we asked" holds until something really happens
    const ticket = Db.table('Tickets').update(t.id, { updatedAt: now, followUpAt: now });
    Tickets.logEvent(t.id, '', 'pending_reminder', { days: s.pendingReminderDays });
    const sent = Notify.requesterReply(ticket, msg, from);
    if (sent) Db.table('Messages').update(msg.id, { emailMessageId: sent });
  },

  /** Automations page: what would happen at the next hourly run (changes nothing), and recent automatic actions. */
  status() {
    const s = Settings.get();
    const now = new Date();
    const p = Maintenance.pendingFollowUps(s, now, true);
    const cutoff = s.autoCloseDays ? new Date(now.getTime() - s.autoCloseDays * 86400000).toISOString() : '';
    const resolved = Db.table('Tickets').filter((x) => x.status === 'RESOLVED');
    const tickets = {};
    Db.table('Tickets').all().forEach((t) => (tickets[t.id] = t));
    const recent = Db.table('Events')
      .all()
      .filter((e) => e.type === 'pending_reminder' || e.type === 'auto_resolved' || e.type === 'automation' || (e.type === 'status' && e.data && e.data.reason === 'auto-close'))
      .reverse()
      .slice(0, 15)
      .map((e) => ({ at: e.at, type: e.type, data: e.data || {}, ticketId: e.ticketId, ticketRef: tickets[e.ticketId] ? Settings.ref(e.ticketId) : '', subject: tickets[e.ticketId] ? tickets[e.ticketId].subject : '' }));
    return {
      pending: p.pending,
      toAsk: p.asked,
      waitingForReply: p.waiting,
      toResolve: p.resolved,
      since: PropertiesService.getScriptProperties().getProperty('PENDING_AUTOMATION_SINCE') || '',
      resolvedOpen: resolved.length,
      toClose: cutoff ? resolved.filter((t) => t.resolvedAt && t.resolvedAt < cutoff).length : 0,
      recent,
    };
  },

  run() {
    const s = Settings.get();
    const now = new Date();
    let closed = 0;
    let reminded = 0;
    const pending = Maintenance.pendingFollowUps(s, now);
    const custom = Automations.run(now);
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
    return { closed, reminded, asked: pending.asked, autoResolved: pending.resolved, automations: custom };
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

/**
 * Run once from the Apps Script editor (as helpdesk@) after the Google directory check was added:
 * approves the new permission and checks that the Workspace directory can be searched.
 */
function authorizeGoogleDirectory() {
  const r = People.People.searchDirectoryPeople({ query: 'a', readMask: 'names,emailAddresses', sources: ['DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE'], pageSize: 5 });
  const n = ((r && r.people) || []).length;
  console.log(n ? 'OK: the help desk can search your Google Workspace directory (' + n + ' sample results).' : 'Authorized, but the directory returned nobody. Check Directory → Directory settings → Sharing settings in the Google Admin console.');
}

/**
 * Run once from the Apps Script editor (as helpdesk@) after the reactivation feature was added and helpdesk@
 * was given its limited Google admin role: approves the permission and checks the role works.
 */
/**
 * Run once after adding "Sign out everywhere": grants the Google sign-out permission. It tries to sign out an
 * account that doesn't exist, so nobody is actually signed out.
 */
function authorizeGoogleSignOut() {
  const domain = String(Session.getEffectiveUser().getEmail()).split('@')[1];
  try {
    AdminDirectory.Users.signOut('signout-permission-check-' + Date.now() + '@' + domain);
    console.log('OK: Google accepted the request.');
  } catch (e) {
    const m = String(e.message || e);
    console.log(Workspace.roleSummary());
    if (/not found|does not exist|resource not found/i.test(m)) console.log('OK: the sign-out permission is approved. Google only checks the admin role (Users → User Security Management) when a real person is signed out, so try Sign out everywhere on a test account.');
    else if (/credentials|not authori[sz]ed|forbidden/i.test(m)) console.log('Approved, but helpdesk@’s admin role can’t sign people out: ' + m + ' — tick Users → User Security Management on the help desk role (Google Admin console → Account → Admin roles) and assign the role for the whole organization.');
    else console.log('Authorized, but Google refused: ' + m + ' — give the help desk admin role the Users → User Security Management privilege (Google Admin console → Account → Admin roles), then run this again.');
  }
}

function authorizeGoogleAdmin() {
  try {
    const r = AdminDirectory.Users.list({ customer: 'my_customer', maxResults: 1, projection: 'basic', viewType: 'admin_view' });
    console.log('OK: helpdesk@ can read Google Workspace users (' + (((r && r.users) || []).length ? 'found users' : 'no users returned') + '). Reactivate is ready.');
  } catch (e) {
    console.log('Authorized, but Google refused: ' + e.message + ' — check that helpdesk@ has the help desk admin role in the Google Admin console (Account → Admin roles).');
  }
}
