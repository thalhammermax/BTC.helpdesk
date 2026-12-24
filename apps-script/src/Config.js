/** Constants and settings (settings are stored as JSON in Script Properties). */
const HD = {
  STATUSES: ['NEW', 'OPEN', 'PENDING', 'ON_HOLD', 'RESOLVED', 'CLOSED'],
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
      // Leave blank to use this deployment's URL. Used for links in emails.
      webAppUrl: '',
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
      sendAcknowledgement: true,
      reopenOnReply: true,
      notifyAgentsOnNew: true,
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
    next.autoCloseDays = Math.max(0, Number(next.autoCloseDays) || 0);
    for (const p of HD.PRIORITIES) {
      const t = next.sla[p] || d.sla[p];
      next.sla[p] = { firstResponseHours: Math.max(0, Number(t.firstResponseHours) || 0), resolutionHours: Math.max(0, Number(t.resolutionHours) || 0) };
    }
    PropertiesService.getScriptProperties().setProperty('settings', JSON.stringify(next));
    Settings._cache = next;
    return next;
  },

  mailbox() {
    return Session.getEffectiveUser().getEmail().toLowerCase();
  },

  appUrl() {
    const s = Settings.get();
    return (s.webAppUrl || ScriptApp.getService().getUrl() || '').replace(/\?.*$/, '');
  },

  ticketUrl(id) {
    return Settings.appUrl() + '?ticket=' + id;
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
