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

// The session token is fixed per person, so it's kept across browser restarts; any call the
// server rejects refreshes it. Re-checked with the server at least every 12 hours.
const FRESH_MS = 12 * 60 * 60 * 1000;

/** The remembered session for this help desk, even if due for a re-check, or null. */
export async function cachedSession() {
  const cfg = await getConfig();
  const { session: cached } = await chrome.storage.local.get('session');
  return cached && cached.url === cfg.webAppUrl ? { data: cached.data, stale: !(cached.expires > Date.now()) } : null;
}

/** Returns {email, name, isAgent, helpdeskName, token} or throws SignedOutError. */
export async function session({ refresh = false } = {}) {
  const cfg = await getConfig();
  if (!cfg.complete) throw new Error('The extension is not configured yet.');
  if (!refresh) {
    const cached = await cachedSession();
    if (cached && !cached.stale) return cached.data;
  }
  const body = await getJson(`${cfg.webAppUrl}?api=session`).catch(async (e) => {
    if (e instanceof SignedOutError) await forget();
    throw e;
  });
  if (!body.ok) {
    if (body.code === 401) await forget();
    throw body.code === 401 ? new SignedOutError(body.error) : new Error(body.error);
  }
  await chrome.storage.local.set({ session: { url: cfg.webAppUrl, data: body.data, expires: Date.now() + FRESH_MS } });
  return body.data;
}

export async function forget() {
  await chrome.storage.local.remove('session');
  await chrome.storage.session.remove('session').catch(() => {});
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
