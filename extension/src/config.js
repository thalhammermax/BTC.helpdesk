// Configuration comes from (in order): Google Admin managed policy → options page.
let managedPromise;
function readManaged() {
  // storage.managed.get can hang when no policy exists on some platforms, so cap the wait (once per page).
  managedPromise ??= Promise.race([
    chrome.storage.managed.get(null).catch(() => ({})),
    new Promise((r) => setTimeout(() => r({}), 400)),
  ]);
  return managedPromise;
}

export async function getConfig() {
  const managed = await readManaged();
  const local = await chrome.storage.sync.get(['webAppUrl']);
  const cfg = { ...local, ...Object.fromEntries(Object.entries(managed).filter(([, v]) => v)) };
  cfg.webAppUrl = (cfg.webAppUrl || '').trim().replace(/[?#].*$/, '');
  cfg.managed = Object.keys(managed).length > 0;
  cfg.complete = /^https:\/\/script\.google\.com\/.+\/exec$/.test(cfg.webAppUrl);
  return cfg;
}

export async function ticketUrl(id) {
  const { webAppUrl } = await getConfig();
  return `${webAppUrl}?ticket=${id}`;
}
