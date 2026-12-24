import { api, cachedSession, forget, session, SignedOutError } from './api.js';
import { getConfig, ticketUrl } from './config.js';

const $ = (s) => document.querySelector(s);
const show = (id) => ['#view-config', '#view-signin', '#view-main'].forEach((v) => $(v).classList.toggle('hidden', v !== id));
const label = (s) => s.replace(/_/g, ' ').toLowerCase().replace(/^\w/, (c) => c.toUpperCase());
const ago = (iso) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : `${Math.floor(s / 86400)}d ago`;
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const openTicket = async (id) => chrome.tabs.create({ url: await ticketUrl(id) });

let cfg;
let tab;

async function init() {
  cfg = await getConfig();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  $('#open-web').onclick = () => cfg.webAppUrl && chrome.tabs.create({ url: cfg.webAppUrl });
  $('#open-options').onclick = () => chrome.runtime.openOptionsPage();
  if (!cfg.complete) return show('#view-config');
  // Open straight away from what we remember; check with the server in the background.
  const cached = await cachedSession();
  if (cached) {
    await main(cached.data);
    if (cached.stale)
      session({ refresh: true }).then(
        (me) => me.email !== cached.data.email && main(me),
        (e) => e instanceof SignedOutError && show('#view-signin'),
      );
    return;
  }
  await connect(false);
}

async function connect(refresh) {
  $('#signin-error').classList.add('hidden');
  try {
    const me = await session({ refresh });
    await main(me);
  } catch (e) {
    show('#view-signin');
    if (!(e instanceof SignedOutError) || refresh) {
      $('#signin-error').textContent = e.message;
      $('#signin-error').classList.remove('hidden');
    }
  }
}

$('#sign-in').onclick = () => chrome.tabs.create({ url: cfg.webAppUrl });
$('#retry').onclick = async () => {
  await forget();
  connect(true);
};

async function main(me) {
  show('#view-main');
  // The full name is long for a popup: "Beth Tikvah Congregation Technology Help Desk" → "Technology Help Desk"
  const name = me.helpdeskName || 'Help Desk';
  const short = /(\S+\s+Help\s*Desk)$/i.exec(name);
  $('#hd-name').textContent = name.length > 24 && short ? short[1] : name;
  $('#hd-name').title = name;
  $('#who').textContent = me.email;
  $('#who').classList.remove('hidden');
  if (me.isAgent) $('#tab-assigned').classList.remove('hidden');

  const pageUrl = tab?.url && /^https?:/.test(tab.url) ? tab.url : '';
  $('#page-url').textContent = pageUrl ? `(${new URL(pageUrl).hostname})` : '';
  if (!pageUrl) $('[name=includeUrl]').closest('label').classList.add('hidden');

  // Draft from the right-click menu
  const { draft } = await chrome.storage.local.get('draft');
  if (draft) {
    $('[name=subject]').value = draft.subject || '';
    $('[name=description]').value = draft.description || '';
    await chrome.storage.local.remove('draft');
  }

  // Categories: show the remembered list now, refresh it quietly.
  const fillCats = (cats) => {
    const sel = $('[name=categoryId]');
    const keep = sel.value;
    sel.innerHTML = '<option value="">— choose —</option>' + cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    sel.value = keep;
  };
  const { categories } = await chrome.storage.local.get('categories');
  if (categories) fillCats(categories);
  api('categories')
    .then((cats) => {
      fillCats(cats);
      chrome.storage.local.set({ categories: cats.map((c) => ({ id: c.id, name: c.name })) });
    })
    .catch((e) => e instanceof SignedOutError && show('#view-signin'));

  document.querySelectorAll('.tabs button').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('[data-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== b.dataset.tab));
      if (b.dataset.tab === 'list') loadList('#list', 'requested');
      if (b.dataset.tab === 'assigned') loadList('#assigned', 'mine');
    };
  });
  refreshUnread();
}

async function refreshUnread() {
  try {
    const { items } = await api('listTickets', { view: 'requested', pageSize: 50 });
    const { seen = {} } = await chrome.storage.local.get('seen');
    const n = items.filter((t) => seen[t.id] && new Date(t.updatedAt).getTime() > seen[t.id]).length;
    $('#unread').textContent = n;
    $('#unread').classList.toggle('hidden', !n);
  } catch {
    /* ignore */
  }
}

async function loadList(sel, view) {
  const el = $(sel);
  el.innerHTML = '<div class="empty">Loading…</div>';
  try {
    const { items } = await api('listTickets', { view, pageSize: 30 });
    const { seen = {} } = await chrome.storage.local.get('seen');
    if (!items.length) {
      el.innerHTML = `<div class="empty">${view === 'mine' ? 'Nothing assigned to you.' : 'You have no tickets yet.'}</div>`;
      return;
    }
    el.innerHTML = items
      .map((t) => {
        const unread = view === 'requested' && seen[t.id] && new Date(t.updatedAt).getTime() > seen[t.id];
        return `<button class="item ${unread ? 'unread' : ''}" data-id="${t.id}" data-updated="${esc(t.updatedAt)}">
          <div class="top"><span class="subj">${esc(t.subject)}</span><span class="badge ${esc(t.status)}">${esc(label(t.status))}</span></div>
          <div class="meta">${esc(t.ref || '#' + t.id)} · updated ${ago(t.updatedAt)}${t.assigneeName ? ` · ${esc(t.assigneeName)}` : ''}</div>
        </button>`;
      })
      .join('');
    el.querySelectorAll('.item').forEach((b) => {
      b.onclick = async () => {
        const { seen = {} } = await chrome.storage.local.get('seen');
        seen[b.dataset.id] = new Date(b.dataset.updated).getTime();
        await chrome.storage.local.set({ seen });
        chrome.runtime.sendMessage('poll');
        openTicket(b.dataset.id);
      };
    });
  } catch (e) {
    el.innerHTML = `<div class="error" style="margin:14px">${esc(e.message)}</div>`;
  }
}

$('#new-form').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = new FormData(ev.target);
  const btn = $('#submit');
  btn.disabled = true;
  btn.textContent = 'Submitting…';
  $('#new-error').classList.add('hidden');
  $('#new-ok').classList.add('hidden');
  try {
    const body = {
      subject: f.get('subject'),
      description: f.get('description'),
      priority: f.get('priority'),
      categoryId: f.get('categoryId') || '',
      channel: 'EXTENSION',
    };
    if (f.get('includeUrl') && tab?.url && /^https?:/.test(tab.url)) body.sourceUrl = tab.url;
    if (f.get('screenshot')) {
      try {
        body.screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 80 });
      } catch {
        /* some pages (chrome://, Web Store) cannot be captured */
      }
    }
    const t = await api('createTicket', body);
    ev.target.reset();
    $('#new-ok').innerHTML = `Ticket <a href="#" id="new-link">${esc(t.ref || '#' + t.id)}</a> created. We'll email you updates.`;
    $('#new-ok').classList.remove('hidden');
    $('#new-link').onclick = () => openTicket(t.id);
    const { seen = {} } = await chrome.storage.local.get('seen');
    seen[t.id] = Date.now();
    await chrome.storage.local.set({ seen });
  } catch (e) {
    if (e instanceof SignedOutError) return show('#view-signin');
    $('#new-error').textContent = e.message;
    $('#new-error').classList.remove('hidden');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Submit ticket';
  }
};

init().catch((e) => {
  document.body.insertAdjacentHTML('beforeend', `<div class="error" style="margin:14px">${esc(e.message)}</div>`);
});
