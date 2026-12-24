/**
 * Password Pusher (pwpush.com or a self-hosted copy): agents turn a password into a link that
 * expires after a few views or days. The password goes straight to Password Pusher and is never
 * saved here: not in the sheet, the ticket, the logs or the activity history.
 * API: POST {base}/api/v2/pushes  {push: {payload, expire_after_days, expire_after_views, ...}} → {html_url, url_token}
 */
const PwPush = {
  TOKEN_KEY: 'PWPUSH_TOKEN',

  config() {
    const s = Settings.get();
    return {
      enabled: s.pwpushEnabled !== false,
      url: String(s.pwpushUrl || 'https://pwpush.com').replace(/\/+$/, ''),
      days: s.pwpushDays || 2,
      views: s.pwpushViews || 3,
      tokenSet: !!PropertiesService.getScriptProperties().getProperty(PwPush.TOKEN_KEY),
    };
  },

  setToken(token) {
    const props = PropertiesService.getScriptProperties();
    if (token === '') props.deleteProperty(PwPush.TOKEN_KEY);
    else if (token) props.setProperty(PwPush.TOKEN_KEY, String(token).trim());
  },

  /** a: {payload, days, views, passphrase, clickToReveal, ticketId}. Returns {url, days, views}. */
  push(user, a) {
    const cfg = PwPush.config();
    if (!cfg.enabled) throw new Error('Password links are turned off in Settings.');
    const payload = String(a.payload || '');
    if (!payload.trim()) throw new Error('Enter the password to share.');
    if (payload.length > 10000) throw new Error('That is too long for a password link.');
    const clamp = (v, lo, hi, d) => Math.min(hi, Math.max(lo, Math.round(Number(v)) || d));
    const days = clamp(a.days, 1, 90, cfg.days);
    const views = clamp(a.views, 1, 100, cfg.views);
    const ticket = a.ticketId ? Tickets.get(a.ticketId) : null;
    const push = {
      kind: 'text',
      payload,
      expire_after_days: days,
      expire_after_views: views,
      deletable_by_viewer: true,
      // An extra click before the password shows, so email link scanners don't use up a view.
      retrieval_step: a.clickToReveal !== false,
    };
    if (a.passphrase) push.passphrase = String(a.passphrase);
    const token = PropertiesService.getScriptProperties().getProperty(PwPush.TOKEN_KEY);
    // The note is only visible to the account owner on pwpush.com, and only with a token.
    if (token && ticket) push.note = Settings.ref(ticket.id) + ' · ' + user.email;
    const headers = { Accept: 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    let res;
    try {
      res = UrlFetchApp.fetch(cfg.url + '/api/v2/pushes', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({ push }),
        headers,
        muteHttpExceptions: true,
        followRedirects: false,
      });
    } catch (e) {
      throw new Error('Could not reach Password Pusher (' + cfg.url + '). Try again in a moment.');
    }
    const code = res.getResponseCode();
    if (code === 401) throw new Error(token ? 'Password Pusher rejected the API token in Settings.' : 'This Password Pusher site needs an API token. An admin can add one in Settings.');
    let body = null;
    try {
      body = JSON.parse(res.getContentText());
    } catch (e) {
      body = null;
    }
    if (code < 200 || code >= 300 || !body || !(body.html_url || body.url_token)) {
      const why = body && typeof body === 'object' ? Object.keys(body).map((k) => k + ' ' + [].concat(body[k]).join(', ')).join('; ') : 'HTTP ' + code;
      throw new Error('Password Pusher did not create the link: ' + String(why).slice(0, 200));
    }
    let url = body.html_url || cfg.url + '/p/' + body.url_token;
    if (push.retrieval_step && !/\/r$/.test(url)) url += '/r';
    if (ticket) Tickets.logEvent(ticket.id, user.email, 'password_link', { days, views, passphrase: !!a.passphrase });
    return { url, days, views };
  },
};
