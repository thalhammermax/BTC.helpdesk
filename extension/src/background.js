import { api } from './api.js';
import { getConfig, ticketUrl } from './config.js';

const POLL_MINUTES = 5;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'hd-page', title: 'Report a problem with this page', contexts: ['page'] });
  chrome.contextMenus.create({ id: 'hd-selection', title: 'Create help desk ticket from “%s”', contexts: ['selection'] });
  chrome.alarms.create('hd-poll', { periodInMinutes: POLL_MINUTES });
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('hd-poll', { periodInMinutes: POLL_MINUTES });
  poll(); // also signs in ahead of time, so the first popup opens instantly
});
chrome.runtime.onInstalled.addListener(() => poll());

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  const draft = {
    subject: info.menuItemId === 'hd-selection' ? info.selectionText.slice(0, 120) : `Problem with ${tab?.title ?? 'a web page'}`.slice(0, 200),
    description: info.menuItemId === 'hd-selection' ? `${info.selectionText}\n\n` : '',
  };
  await chrome.storage.local.set({ draft });
  try {
    await chrome.action.openPopup();
  } catch {
    const cfg = await getConfig();
    if (cfg.webAppUrl) chrome.tabs.create({ url: `${cfg.webAppUrl}?page=new` });
  }
});

/** Poll for updates to the user's tickets and show a badge / notification. */
async function poll() {
  const cfg = await getConfig();
  if (!cfg.complete) return;
  try {
    const { items } = await api('listTickets', { view: 'requested', pageSize: 50 });
    const { seen = {}, statuses = {} } = await chrome.storage.local.get(['seen', 'statuses']);
    let unread = 0;
    for (const t of items) {
      if (seen[t.id] && new Date(t.updatedAt).getTime() > seen[t.id]) unread++;
      if (statuses[t.id] && statuses[t.id] !== t.status && ['RESOLVED', 'PENDING'].includes(t.status)) {
        chrome.notifications.create(`hd-${t.id}`, {
          type: 'basic',
          iconUrl: chrome.runtime.getURL('icons/icon128.png'),
          title: `Ticket ${t.ref || '#' + t.id} ${t.status === 'RESOLVED' ? 'resolved' : 'updated'}`,
          message: t.subject,
        });
      }
      statuses[t.id] = t.status;
      if (!seen[t.id]) seen[t.id] = new Date(t.updatedAt).getTime();
    }
    await chrome.storage.local.set({ seen, statuses });
    chrome.action.setBadgeBackgroundColor({ color: '#2a78d6' });
    chrome.action.setBadgeText({ text: unread ? String(unread) : '' });
  } catch {
    chrome.action.setBadgeText({ text: '' }); // signed out or offline
  }
}

chrome.alarms.onAlarm.addListener((a) => a.name === 'hd-poll' && poll());
chrome.notifications.onClicked.addListener(async (id) => {
  if (id.startsWith('hd-')) chrome.tabs.create({ url: await ticketUrl(id.slice(3)) });
});
chrome.runtime.onMessage.addListener((msg) => {
  if (msg === 'poll') poll();
});
