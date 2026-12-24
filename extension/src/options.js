import { getConfig } from './config.js';
import { forget } from './api.js';

const form = document.getElementById('f');
form.onsubmit = async (e) => {
  e.preventDefault();
  const url = form.webAppUrl.value.trim().replace(/[?#].*$/, '');
  const ok = /^https:\/\/script\.google\.com\/.+\/exec$/.test(url);
  document.getElementById('bad').classList.toggle('hidden', ok);
  if (!ok) return;
  await chrome.storage.sync.set({ webAppUrl: url });
  await forget();
  document.getElementById('saved').classList.remove('hidden');
};
const cfg = await getConfig();
const local = await chrome.storage.sync.get(['webAppUrl']);
form.webAppUrl.value = (cfg.managed ? cfg.webAppUrl : local.webAppUrl) || '';
if (cfg.managed) {
  document.getElementById('managed').classList.remove('hidden');
  form.querySelectorAll('input, button').forEach((el) => (el.disabled = true));
}
