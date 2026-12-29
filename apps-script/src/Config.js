/** Constants and settings (settings are stored as JSON in Script Properties). */
const HD = {
  STATUSES: ['NEW', 'OPEN', 'PENDING', 'ON_HOLD', 'RESOLVED', 'CLOSED'],
  SOS_MESSAGE:
    'So I can see your screen and help:\n1. Go to {link} and click the download button.\n2. Open the Splashtop SOS app it downloads.\n3. Tell me the 9-digit code it shows (reply to this email, or call me).\nI can only see your screen while the SOS window is open, and you can close it at any time.',
  OPEN_STATUSES: ['NEW', 'OPEN', 'PENDING', 'ON_HOLD'],
  PRIORITIES: ['LOW', 'NORMAL', 'HIGH', 'URGENT'],
  ROLES: ['REQUESTER', 'AGENT', 'ADMIN'],
  STRATEGIES: ['NONE', 'ROUND_ROBIN', 'LEAST_LOADED'],
  MAX_ATTACHMENT_BYTES: 20 * 1024 * 1024,
};

const Settings = {
  defaults() {
    return {
      helpdeskName: 'Beth Tikvah Congregation Technology Help Desk',
      mailFromName: 'Beth Tikvah Congregation Technology Help Desk',
      // The address tickets are sent to and replies come from. Blank = the account that runs the script.
      // When it's a different mailbox, that mailbox forwards to the script account, and the script
      // account has it as a verified "Send mail as" address.
      helpdeskAddress: '',
      // Mail received before this date (yyyy/mm/dd) is never turned into tickets. Set by setup().
      mailStartDate: '',
      // Ticket numbers look like PREFIX-YY-NNN (e.g. BTC-26-001); the count restarts each year.
      ticketPrefix: 'BTC',
      // Leave blank to use this deployment's URL. Used for links in emails.
      webAppUrl: '',
      // The deployment open to anyone, used for ticket links in requester emails. Blank = PUBLIC_WEB_APP_URL in Code.js.
      publicUrl: '',
      // Domains staff can sign in from / that count as "internal"
      orgDomain: 'beth-tikvah.org',
      // Only accept new tickets by email from these domains (blank = anyone). Existing users are always accepted.
      allowedDomains: [],
      // Comma-separated emails that are always administrators
      bootstrapAdmins: [],
      defaultTeamId: '',
      sla: {
        URGENT: { firstResponseHours: 1, resolutionHours: 4 },
        HIGH: { firstResponseHours: 4, resolutionHours: 24 },
        NORMAL: { firstResponseHours: 8, resolutionHours: 72 },
        LOW: { firstResponseHours: 24, resolutionHours: 168 },
      },
      autoCloseDays: 7,
      pendingReminderDays: 5,
      pendingResolveDays: 3,
      pendingReminderMessage: '',
      // Password Pusher links for agents
      // Splashtop SOS: a button that adds download-and-code instructions to the reply
      sosEnabled: true,
      sosUrl: 'https://sos.splashtop.com',
      sosMessage: '',
      // Microsoft Entra: create accounts from access requests (secret kept in script properties)
      msEnabled: false,
      msTenantId: '',
      msClientId: '',
      msDomain: 'beth-tikvah.org',
      msGroupId: '',
      msGoogleAppId: '',
      // never reset from the help desk (on top of owners and anyone with an Entra admin role)
      msProtected: [],
      gProtectedGroups: [],
      gProtectedOUs: [],
      msApps: [],
      pwpushEnabled: true,
      pwpushUrl: 'https://pwpush.com',
      pwpushDays: 2,
      pwpushViews: 3,
      sendAcknowledgement: true,
      reopenOnReply: true,
      notifyAgentsOnNew: true,
      // An agent who replies to or adds a note on an unassigned ticket becomes its assignee.
      assignOnAgentComment: true,
      // These people get an email about every new ticket, whoever it's assigned to. null = the owners.
      alwaysNotify: null,
      archiveProcessedMail: true,
      processedLabel: 'Helpdesk/Processed',
    };
  },

  _cache: null,

  get() {
    if (Settings._cache) return Settings._cache;
    const raw = PropertiesService.getScriptProperties().getProperty('settings');
    const saved = raw ? JSON.parse(raw) : {};
    const d = Settings.defaults();
    const s = Object.assign({}, d, saved);
    s.sla = Object.assign({}, d.sla, saved.sla || {});
    Settings._cache = s;
    return s;
  },

  save(patch) {
    const current = Settings.get();
    const d = Settings.defaults();
    const next = Object.assign({}, current);
    for (const k of Object.keys(patch || {})) if (k in d) next[k] = patch[k];
    next.allowedDomains = Rules.parseList(next.allowedDomains).map((x) => x.toLowerCase().replace(/^@/, ''));
    next.bootstrapAdmins = Rules.parseList(next.bootstrapAdmins).map((x) => x.toLowerCase());
    if (next.alwaysNotify != null) {
      next.alwaysNotify = Rules.parseList(next.alwaysNotify).map((x) => x.toLowerCase());
      for (const e of next.alwaysNotify) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Not a valid email address: ' + e);
    }
    next.helpdeskAddress = String(next.helpdeskAddress || '').trim().toLowerCase();
    next.ticketPrefix = String(next.ticketPrefix == null ? 'BTC' : next.ticketPrefix).trim().toUpperCase();
    if (next.ticketPrefix && !/^[A-Z][A-Z0-9]{0,9}$/.test(next.ticketPrefix)) throw new Error('Ticket prefix must be letters/digits, starting with a letter (e.g. BTC).');
    if (next.helpdeskAddress && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.helpdeskAddress)) throw new Error('Help desk address is not a valid email address.');
    if (next.mailStartDate && !/^\d{4}\/\d{2}\/\d{2}$/.test(next.mailStartDate)) throw new Error('Mail start date must look like 2026/12/31.');
    next.autoCloseDays = Math.max(0, Number(next.autoCloseDays) || 0);
    next.pendingReminderDays = Math.min(365, Math.max(0, Math.round(Number(next.pendingReminderDays)) || 0));
    next.pendingResolveDays = Math.min(365, Math.max(0, Math.round(Number(next.pendingResolveDays)) || 0));
    next.pendingReminderMessage = String(next.pendingReminderMessage || '').slice(0, 2000);
    next.pwpushUrl = String(next.pwpushUrl || 'https://pwpush.com').trim().replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9.-]+(:\d+)?(\/[^\s]*)?$/i.test(next.pwpushUrl)) throw new Error('Password Pusher address must start with https://');
    next.pwpushDays = Math.min(90, Math.max(1, Math.round(Number(next.pwpushDays)) || 2));
    next.pwpushViews = Math.min(100, Math.max(1, Math.round(Number(next.pwpushViews)) || 3));
    next.pwpushEnabled = next.pwpushEnabled !== false;
    next.msEnabled = !!next.msEnabled;
    next.msProtected = Rules.parseList(next.msProtected).map((x) => x.toLowerCase());
    next.gProtectedGroups = Rules.parseList(next.gProtectedGroups).map((x) => x.toLowerCase());
    for (const x of next.gProtectedGroups) if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x)) throw new Error('Off-limits groups take group email addresses: ' + x);
    next.gProtectedOUs = (Array.isArray(next.gProtectedOUs) ? next.gProtectedOUs : String(next.gProtectedOUs || '').split(/\n/))
      .map((x) => String(x).trim().replace(/(.)\/+$/, '$1'))
      .filter(Boolean);
    for (const x of next.gProtectedOUs) if (x.charAt(0) !== '/') throw new Error('Off-limits OUs are paths starting with /, e.g. /Admins: ' + x);
    const guid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    // SSO apps (e.g. Amazon Business): "Name | group object ID | enterprise app object ID (optional)", one per line
    next.msApps = (Array.isArray(next.msApps) ? next.msApps.map((x) => (typeof x === 'string' ? x : [x.name, x.groupId, x.appId || ''].join(' | '))) : String(next.msApps || '').split(/\n/))
      .map((line) => String(line).trim())
      .filter(Boolean)
      .map((line) => {
        const [name, groupId, appId] = line.split('|').map((x) => String(x || '').trim());
        if (!name || !guid.test(groupId || '')) throw new Error('Each app line is: Name | group object ID | enterprise app object ID (optional). Check: ' + line);
        if (appId && !guid.test(appId)) throw new Error('The enterprise app object ID for ' + name + ' should look like 00000000-0000-0000-0000-000000000000.');
        return { name: name.slice(0, 60), groupId: groupId.toLowerCase(), appId: (appId || '').toLowerCase() };
      });
    if (new Set(next.msApps.map((x) => x.name.toLowerCase())).size !== next.msApps.length) throw new Error('Two apps have the same name.');
    for (const k of ['msTenantId', 'msClientId', 'msGroupId', 'msGoogleAppId', 'msDomain']) next[k] = String(next[k] || '').trim();
    next.msDomain = next.msDomain.toLowerCase().replace(/^@/, '');
    if (next.msTenantId && !guid.test(next.msTenantId) && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(next.msTenantId)) throw new Error('Tenant ID should look like 00000000-0000-0000-0000-000000000000 (Entra → Overview).');
    if (next.msClientId && !guid.test(next.msClientId)) throw new Error('Client (application) ID should look like 00000000-0000-0000-0000-000000000000.');
    if (next.msGroupId && !guid.test(next.msGroupId)) throw new Error('Group object ID should look like 00000000-0000-0000-0000-000000000000.');
    if (next.msGoogleAppId && !guid.test(next.msGoogleAppId)) throw new Error('Google Workspace app object ID should look like 00000000-0000-0000-0000-000000000000.');
    if (next.msDomain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(next.msDomain)) throw new Error('Account domain should look like beth-tikvah.org.');
    next.sosEnabled = next.sosEnabled !== false;
    next.sosUrl = String(next.sosUrl || 'https://sos.splashtop.com').trim();
    if (!/^https:\/\/\S+$/i.test(next.sosUrl)) throw new Error('The SOS link must start with https://');
    next.sosMessage = String(next.sosMessage || '').slice(0, 2000);
    for (const p of HD.PRIORITIES) {
      const t = next.sla[p] || d.sla[p];
      next.sla[p] = { firstResponseHours: Math.max(0, Number(t.firstResponseHours) || 0), resolutionHours: Math.max(0, Number(t.resolutionHours) || 0) };
    }
    PropertiesService.getScriptProperties().setProperty('settings', JSON.stringify(next));
    Settings._cache = next;
    return next;
  },

  /** A ticket's number as people see it, e.g. "BTC-26-001". */
  ref(id) {
    return Refs.of(id);
  },

  /** The help desk's email address (receives tickets, sends replies). */
  mailbox() {
    return (Settings.get().helpdeskAddress || Settings.scriptAccount()).toLowerCase();
  },

  /** The Google account the script runs as (whose Gmail it reads). */
  scriptAccount() {
    return Session.getEffectiveUser().getEmail().toLowerCase();
  },

  /** Our own addresses: never requesters or CCs, and mail from them is never a ticket. */
  /** True for the help desk's own addresses, including tagged ones like helpdesk+btc-26-001@. */
  isOwnAddress(email) {
    const e = String(email || '').toLowerCase().replace(/\+[^@]*@/, '@');
    return Settings.ownAddresses().indexOf(e) >= 0;
  },

  /** Reply-To for staff emails: the mailbox tagged with the ticket number, so replies thread even if Gmail treats helpdesk@ as "you". */
  taggedMailbox(id) {
    const box = Settings.mailbox();
    if (box !== Settings.scriptAccount()) return box; // another account's search can't see tagged addresses
    return box.replace('@', '+' + Settings.ref(id).toLowerCase() + '@');
  },

  ownAddresses() {
    const list = [Settings.mailbox(), Settings.scriptAccount()];
    return list.filter((v, i) => list.indexOf(v) === i);
  },

  appUrl() {
    const s = Settings.get();
    return (s.webAppUrl || ScriptApp.getService().getUrl() || '').replace(/\?.*$/, '');
  },

  ticketUrl(id) {
    return Settings.appUrl() + '?ticket=' + id;
  },

  /** The deployment anyone can open (for ticket links). Falls back to the main one. */
  publicUrl() {
    return (Settings.get().publicUrl || (typeof PUBLIC_WEB_APP_URL !== 'undefined' && PUBLIC_WEB_APP_URL) || Settings.appUrl()).replace(/\?.*$/, '');
  },

  /** Due dates from the priority's targets, or from a rule's custom SLA (override) where it sets hours. */
  slaDue(priority, fromDate, override) {
    const t = Settings.get().sla[priority] || Settings.get().sla.NORMAL;
    const o = override || {};
    const first = o.firstResponseHours != null ? o.firstResponseHours : t.firstResponseHours;
    const res = o.resolutionHours != null ? o.resolutionHours : t.resolutionHours;
    const from = fromDate ? new Date(fromDate).getTime() : Date.now();
    return {
      firstResponseDue: first ? new Date(from + first * 3600000).toISOString() : '',
      resolutionDue: res ? new Date(from + res * 3600000).toISOString() : '',
    };
  },
};
