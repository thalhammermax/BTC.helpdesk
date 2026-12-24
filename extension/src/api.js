// Talks to the Apps Script web app. The web app only allows people signed in to a
// beth-tikvah.org Google account, so requests carry the browser's Google sign-in cookies.
// Writes also carry a per-user token from ?api=session to block cross-site request forgery.
import { getConfig } from './config.js';

export class SignedOutError extends Error {
  constructor(msg) {
    super(msg || 'Sign in to your Google Workspace account to use the help desk.');
    this.status = 401;
  }
}

async function getJson(url, init) {
  let res;
  try {
    res = await fetch(url, { credentials: 'include', redirect: 'follow', cache: 'no-store', ...init });
  } catch {
    throw new Error('Could not reach the help desk. Check your connection.');
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // Google sends an HTML sign-in or "no access" page when the user isn't signed in to the right account.
    throw new SignedOutError();
  }
}

/** Returns {email, name, isAgent, helpdeskName, token} or throws SignedOutError. */
export async function session({ refresh = false } = {}) {
  const cfg = await getConfig();
  if (!cfg.complete) throw new Error('The extension is not configured yet.');
  if (!refresh) {
    const { session: cached } = await chrome.storage.session.get('session');
    if (cached && cached.url === cfg.webAppUrl && cached.expires > Date.now()) return cached.data;
  }
  const body = await getJson(`${cfg.webAppUrl}?api=session`);
  if (!body.ok) throw body.code === 401 ? new SignedOutError(body.error) : new Error(body.error);
  await chrome.storage.session.set({ session: { url: cfg.webAppUrl, data: body.data, expires: Date.now() + 30 * 60 * 1000 } });
  return body.data;
}

export async function forget() {
  await chrome.storage.session.remove('session');
}

/** Call an API method, e.g. api('listTickets', {view: 'requested'}). */
export async function api(method, args, retried) {
  const cfg = await getConfig();
  const s = await session({ refresh: !!retried });
  const body = await getJson(cfg.webAppUrl, {
    method: 'POST',
    // text/plain keeps this a "simple" request; Apps Script doesn't answer CORS preflights
    headers: { 'content-type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ method, args: args || {}, token: s.token }),
  });
  if (!body.ok && body.code === 401 && !retried) return api(method, args, true);
  if (!body.ok) {
    if (body.code === 401) throw new SignedOutError(body.error);
    throw new Error(body.error || 'Request failed');
  }
  return body.data;
}
