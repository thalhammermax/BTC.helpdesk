/**
 * One-time import from Jira Service Management.
 *
 * An owner pastes an Atlassian API token on the System page. The import then runs here, server-side,
 * as the help desk account. It runs in chunks of a few minutes and continues on a one-minute trigger
 * until it is done, then deletes the token. It is safe to re-run: issues already imported are skipped.
 *
 * Numbering: every ticket (imported or not) gets a BTC-YY-NNN number by its created date, oldest first.
 * The plan is worked out up front, so tickets that already exist here are renumbered into the same
 * sequence. Each imported ticket keeps its Jira key (e.g. BTC-123) in `externalKey`, for search and
 * for replies to old Jira emails. A ticket that both systems received from the same email is matched
 * up, not duplicated: it keeps its own messages and gains the Jira comments.
 */
const Jira = {
  BUDGET_MS: 4.5 * 60 * 1000,
  PAGE: 20,
  MAX_ATTACHMENT: 25 * 1024 * 1024,

  props() {
    return PropertiesService.getScriptProperties();
  },

  conf() {
    const p = Jira.props();
    return { site: p.getProperty('JIRA_SITE') || '', project: p.getProperty('JIRA_PROJECT') || '', auth: p.getProperty('JIRA_AUTH') || '', who: p.getProperty('JIRA_WHO') || '' };
  },

  state() {
    const raw = Jira.props().getProperty('jiraImport');
    return raw ? JSON.parse(raw) : { status: 'idle' };
  },

  saveState(st) {
    Jira.props().setProperty('jiraImport', JSON.stringify(st));
    return st;
  },

  /** Plan (key → number, key → existing ticket id) is bigger than one property can hold, so it's split. */
  savePlan(plan) {
    const p = Jira.props();
    const json = JSON.stringify(plan);
    const parts = Math.ceil(json.length / 8000) || 1;
    for (let i = 0; i < parts; i++) p.setProperty('jiraPlan.' + i, json.slice(i * 8000, (i + 1) * 8000));
    p.setProperty('jiraPlanParts', String(parts));
  },

  plan() {
    if (Jira._plan) return Jira._plan;
    const p = Jira.props();
    const parts = Number(p.getProperty('jiraPlanParts') || 0);
    let json = '';
    for (let i = 0; i < parts; i++) json += p.getProperty('jiraPlan.' + i) || '';
    Jira._plan = json ? JSON.parse(json) : { refs: {}, adopt: {} };
    return Jira._plan;
  },

  clearPlan() {
    const p = Jira.props();
    const parts = Number(p.getProperty('jiraPlanParts') || 0);
    for (let i = 0; i < parts; i++) p.deleteProperty('jiraPlan.' + i);
    p.deleteProperty('jiraPlanParts');
    for (const k of Object.keys(p.getProperties())) if (k.indexOf('refFloor-') === 0) p.deleteProperty(k);
    Jira._plan = null;
  },

  // ---------- HTTP ----------

  request(method, path, body) {
    const c = Jira.conf();
    if (!c.auth) throw new Error('Connect to Jira first.');
    const url = /^https:/.test(path) ? path : 'https://' + c.site + path;
    const opts = { method, muteHttpExceptions: true, headers: { Authorization: 'Basic ' + c.auth, Accept: 'application/json' } };
    if (body) {
      opts.contentType = 'application/json';
      opts.payload = JSON.stringify(body);
    }
    for (let attempt = 0; ; attempt++) {
      const res = UrlFetchApp.fetch(url, opts);
      const code = res.getResponseCode();
      if (code === 429 && attempt < 3) {
        Utilities.sleep(2000 * (attempt + 1));
        continue;
      }
      if (code === 401 || code === 403) throw new Error('Jira refused the API token (' + code + '). Check the email address and token.');
      if (code >= 400) throw new Error('Jira error ' + code + ' on ' + path.split('?')[0] + ': ' + res.getContentText().slice(0, 200));
      return method === 'get' && /\/attachment\/content\//.test(path) ? res : JSON.parse(res.getContentText() || '{}');
    }
  },

  download(url) {
    const c = Jira.conf();
    const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, headers: { Authorization: 'Basic ' + c.auth } });
    if (res.getResponseCode() >= 400) throw new Error('download failed (' + res.getResponseCode() + ')');
    return res.getBlob();
  },

  search(jql, fields, pageToken, max, expand) {
    const body = { jql, fields, maxResults: max };
    if (pageToken) body.nextPageToken = pageToken;
    if (expand) body.expand = expand;
    return Jira.request('post', '/rest/api/3/search/jql', body);
  },

  jql() {
    return 'project = "' + Jira.conf().project + '" ORDER BY created ASC';
  },

  // ---------- connect ----------

  /** Check the token and count the project's issues. */
  connect(a) {
    const site = String(a.site || '').trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
    const project = String(a.project || '').trim().toUpperCase();
    const email = String(a.email || '').trim();
    const token = String(a.token || '').trim();
    if (!/^[a-z0-9-]+\.atlassian\.net$/.test(site)) throw new Error('Site should look like yourname.atlassian.net.');
    if (!/^[A-Z][A-Z0-9_]+$/.test(project)) throw new Error('Enter the Jira project key, e.g. BTC.');
    if (!email || !token) throw new Error('Enter your Atlassian email and API token.');
    const p = Jira.props();
    p.setProperty('JIRA_SITE', site);
    p.setProperty('JIRA_PROJECT', project);
    p.setProperty('JIRA_AUTH', Utilities.base64Encode(email + ':' + token, Utilities.Charset.UTF_8));
    try {
      const me = Jira.request('get', '/rest/api/3/myself');
      p.setProperty('JIRA_WHO', me.displayName || email);
      Jira.search(Jira.jql(), ['created'], '', 1);
    } catch (e) {
      p.deleteProperty('JIRA_AUTH');
      throw e;
    }
    return Jira.status();
  },

  forget() {
    const p = Jira.props();
    for (const k of ['JIRA_AUTH', 'JIRA_WHO']) p.deleteProperty(k);
    Jira.stopTrigger();
    const st = Jira.state();
    if (st.status === 'running') Jira.saveState(Object.assign(st, { status: 'stopped' }));
    return Jira.status();
  },

  status() {
    const c = Jira.conf();
    const st = Jira.state();
    return {
      connected: !!c.auth,
      site: c.site || 'beth-tikvah.atlassian.net',
      project: c.project || 'BTC',
      who: c.who,
      state: st,
      imported: Db.table('Tickets').filter((t) => t.externalKey).length,
    };
  },

  // ---------- run ----------

  start() {
    const st = Jira.state();
    if (st.status === 'running') return Jira.status();
    Jira.makePlan();
    Jira.saveState({ status: 'running', startedAt: Db.now(), pageToken: '', imported: 0, matched: 0, skipped: 0, attachments: 0, errors: [], total: Object.keys(Jira.plan().refs).length });
    Jira.stopTrigger();
    ScriptApp.newTrigger('jiraImportContinue').timeBased().everyMinutes(1).create();
    Jira.run(Jira.BUDGET_MS - 60 * 1000);
    return Jira.status();
  },

  cancel() {
    Jira.stopTrigger();
    const st = Jira.state();
    if (st.status === 'running') Jira.saveState(Object.assign(st, { status: 'stopped', finishedAt: Db.now() }));
    return Jira.status();
  },

  stopTrigger() {
    for (const t of ScriptApp.getProjectTriggers()) if (t.getHandlerFunction() === 'jiraImportContinue') ScriptApp.deleteTrigger(t);
  },

  /**
   * Number everything by created date. Existing tickets that look like the same email as a Jira issue
   * (same subject, created within 3 hours) are matched to it instead of becoming a second ticket.
   */
  makePlan() {
    const issues = [];
    let token = '';
    do {
      const page = Jira.search(Jira.jql(), ['created', 'summary'], token, 100);
      for (const i of page.issues || []) issues.push({ key: i.key, created: new Date(i.fields.created).toISOString(), subject: Jira.cleanSubject(i.fields.summary) });
      token = page.isLast ? '' : page.nextPageToken || '';
    } while (token);

    return Db.withLock(() => {
      const prefix = Settings.get().ticketPrefix;
      const natives = Db.table('Tickets').filter((t) => !t.externalKey);
      const adopt = {};
      const taken = {};
      for (const i of issues) {
        const hit = natives.find(
          (t) => !taken[t.id] && Jira.cleanSubject(t.subject).toLowerCase() === i.subject.toLowerCase() && Math.abs(new Date(t.createdAt) - new Date(i.created)) < 3 * 3600000,
        );
        if (hit) {
          adopt[i.key] = hit.id;
          taken[hit.id] = true;
        }
      }
      const all = issues
        .map((i) => ({ key: i.key, created: i.created }))
        .concat(natives.filter((t) => !taken[t.id]).map((t) => ({ nativeId: t.id, created: t.createdAt })))
        .sort((x, y) => (x.created < y.created ? -1 : x.created > y.created ? 1 : 0));
      const seq = {};
      const refs = {};
      // Clear existing numbers first so renumbering can't briefly collide.
      for (const t of natives) if (t.ref) Db.table('Tickets').update(t.id, { ref: '' });
      for (const x of all) {
        const yy = Refs.yearOf(x.created);
        seq[yy] = (seq[yy] || 0) + 1;
        const ref = Refs.format(prefix, yy, seq[yy]);
        if (x.key) refs[x.key] = ref;
        else Db.table('Tickets').update(x.nativeId, { ref });
      }
      for (const key of Object.keys(adopt)) Db.table('Tickets').update(adopt[key], { ref: refs[key] });
      const p = Jira.props();
      for (const yy of Object.keys(seq)) p.setProperty('refFloor-' + yy, String(seq[yy]));
      Jira.savePlan({ refs, adopt });
      return { issues: issues.length, matched: Object.keys(adopt).length };
    });
  },

  /** Import as many issues as fit in the time budget. Returns the state. */
  run(budgetMs) {
    const deadline = Date.now() + (budgetMs || Jira.BUDGET_MS);
    const p = Jira.props();
    const busy = Number(p.getProperty('jiraRunUntil') || 0);
    if (busy > Date.now()) return Jira.state();
    p.setProperty('jiraRunUntil', String(deadline + 30000));
    let st = Jira.state();
    try {
      if (st.status !== 'running') return st;
      const fields = ['summary', 'status', 'priority', 'reporter', 'assignee', 'created', 'updated', 'resolutiondate', 'labels', 'attachment', 'description'];
      while (Date.now() < deadline) {
        const page = Jira.search(Jira.jql(), fields, st.pageToken, Jira.PAGE, 'renderedFields');
        let finishedPage = true;
        for (const issue of page.issues || []) {
          if (Date.now() > deadline) {
            finishedPage = false;
            break;
          }
          try {
            const r = Jira.importIssue(issue);
            st[r.result] = (st[r.result] || 0) + 1;
            st.attachments = (st.attachments || 0) + (r.files || 0);
          } catch (e) {
            st.errors.push(issue.key + ': ' + e.message);
            if (st.errors.length > 50) st.errors = st.errors.slice(-50);
          }
          Jira.saveState(st);
        }
        if (!finishedPage) break;
        if (page.isLast || !page.nextPageToken) {
          st.status = 'done';
          st.finishedAt = Db.now();
          Jira.finish();
          break;
        }
        st.pageToken = page.nextPageToken;
        Jira.saveState(st);
      }
    } catch (e) {
      st.lastError = e.message;
      if (/refused the API token/.test(e.message)) {
        st.status = 'error';
        Jira.stopTrigger();
      }
    } finally {
      Jira.saveState(st);
      p.deleteProperty('jiraRunUntil');
    }
    return st;
  },

  finish() {
    Jira.props().deleteProperty('JIRA_AUTH'); // the token is only needed for the import
    Jira.stopTrigger();
    Jira.clearPlan();
  },

  // ---------- one issue ----------

  cleanSubject(s) {
    return String(s || '(no subject)').replace(/^\s*\[EXTERNAL\]\s*/i, '').trim() || '(no subject)';
  },

  mapPriority(name) {
    const n = String(name || '').toLowerCase();
    if (/highest|critical|blocker|urgent/.test(n)) return 'URGENT';
    if (/high/.test(n)) return 'HIGH';
    if (/low/.test(n)) return 'LOW';
    return 'NORMAL';
  },

  mapStatus(status, resolvedAt, hasAssignee) {
    const name = String((status && status.name) || '').toLowerCase();
    const cat = (status && status.statusCategory && status.statusCategory.key) || '';
    if (cat === 'done' || /resolved|closed|done|cancel|declin/.test(name)) {
      if (/cancel|declin|closed/.test(name)) return 'CLOSED';
      const days = Settings.get().autoCloseDays;
      return days && resolvedAt && Date.now() - new Date(resolvedAt) > days * 86400000 ? 'CLOSED' : 'RESOLVED';
    }
    if (/waiting for customer|pending|awaiting customer/.test(name)) return 'PENDING';
    if (/hold|escalat/.test(name)) return 'ON_HOLD';
    if (cat === 'new' && !hasAssignee) return 'NEW';
    return 'OPEN';
  },

  text(html, fallback) {
    let t = html ? Mail.htmlToText(html) : typeof fallback === 'string' ? fallback : '';
    return t.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  },

  /** Email for a Jira user. Jira hides it for some accounts; the service desk API shows customers'. */
  email(user, key) {
    if (!user) return '';
    Jira._emails = Jira._emails || {};
    if (user.emailAddress) return (Jira._emails[user.accountId] = user.emailAddress.toLowerCase());
    if (Jira._emails[user.accountId] != null) return Jira._emails[user.accountId];
    let e = '';
    if (/@/.test(user.displayName || '') && /^\S+@\S+\.\S+$/.test(user.displayName)) e = user.displayName;
    if (!e && key) {
      try {
        const r = Jira.request('get', '/rest/servicedeskapi/request/' + encodeURIComponent(key));
        if (r.reporter && r.reporter.accountId === user.accountId && r.reporter.emailAddress) e = r.reporter.emailAddress;
      } catch (err) {
        // not a service desk request, or no access: fall through
      }
    }
    if (!e) {
      try {
        const u = Jira.request('get', '/rest/api/3/user?accountId=' + encodeURIComponent(user.accountId));
        e = u.emailAddress || '';
      } catch (err) {
        e = '';
      }
    }
    return (Jira._emails[user.accountId] = String(e).toLowerCase());
  },

  comments(key) {
    const out = [];
    for (let start = 0; ; ) {
      const r = Jira.request('get', '/rest/api/3/issue/' + encodeURIComponent(key) + '/comment?orderBy=created&maxResults=100&startAt=' + start + '&expand=renderedBody,properties');
      const list = r.comments || [];
      out.push.apply(out, list);
      start += list.length;
      if (!list.length || start >= (r.total || 0)) break;
    }
    return out;
  },

  /** Returns {result: 'imported' | 'matched' (joined an existing ticket) | 'skipped' (already here), files}. */
  importIssue(issue) {
    const key = issue.key;
    if (Db.table('Tickets').filter((t) => t.externalKey === key).length) return { result: 'skipped' };
    const f = issue.fields;
    const rf = issue.renderedFields || {};
    const plan = Jira.plan();

    const reporterEmail = Jira.email(f.reporter, key);
    const reporterName = (f.reporter && f.reporter.displayName) || reporterEmail || 'Unknown';
    const requesterEmail = reporterEmail || 'jira-' + String((f.reporter && f.reporter.accountId) || key).replace(/[^A-Za-z0-9]/g, '').slice(-24).toLowerCase() + '@unknown.invalid';
    const assigneeEmail = Jira.email(f.assignee, '');
    const comments = Jira.comments(key);

    // Attachments are fetched before taking the lock (downloads can be slow).
    const blobs = [];
    for (const a of f.attachment || []) {
      if (a.size > Jira.MAX_ATTACHMENT) continue;
      try {
        blobs.push({ meta: a, blob: Jira.download(a.content).setName(a.filename) });
      } catch (e) {
        // keep going; the ticket notes which files were left behind
        blobs.push({ meta: a, error: e.message });
      }
    }

    return Db.withLock(() => {
      if (Db.table('Tickets').filter((t) => t.externalKey === key).length) return { result: 'skipped' };
      const created = new Date(f.created).toISOString();
      const updated = f.updated ? new Date(f.updated).toISOString() : created;
      const resolvedAt = f.resolutiondate ? new Date(f.resolutiondate).toISOString() : '';
      const requester = Users.findOrCreate(requesterEmail, reporterName);
      let assignee = '';
      if (assigneeEmail) {
        const u = Users.findOrCreate(assigneeEmail, f.assignee.displayName);
        if (u.role === 'REQUESTER') Db.table('Users').update(u.email, { role: 'AGENT' });
        assignee = u.email;
      } else if (f.assignee) {
        const byName = Users.agents().find((u) => u.name.toLowerCase() === String(f.assignee.displayName).toLowerCase());
        if (byName) assignee = byName.email;
      }

      const adoptId = plan.adopt[key];
      const existing = adoptId ? Db.table('Tickets').get(adoptId) : null;
      let ticket;
      if (existing) {
        ticket = Db.table('Tickets').update(existing.id, { externalKey: key, tags: Jira.tags(existing.tags, f.labels), ref: plan.refs[key] || existing.ref });
      } else {
        const status = Jira.mapStatus(f.status, resolvedAt, !!assignee);
        const priority = Jira.mapPriority(f.priority && f.priority.name);
        const open = status !== 'RESOLVED' && status !== 'CLOSED';
        const due = open ? Settings.slaDue(priority, created) : { firstResponseDue: '', resolutionDue: '' };
        const description = Jira.text(rf.description, f.description);
        ticket = Db.table('Tickets').insert({
          id: Tickets.nextId(),
          ref: plan.refs[key] || Refs.next(created),
          externalKey: key,
          subject: Jira.cleanSubject(f.summary).slice(0, 500),
          description,
          status,
          priority,
          channel: 'JIRA',
          requesterEmail: requester.email,
          requesterName: requester.name,
          assigneeEmail: assignee,
          teamId: open ? Settings.get().defaultTeamId || '' : '',
          categoryId: '',
          tags: Jira.tags([], f.labels).concat(reporterEmail ? [] : ['no-email']),
          watchers: [],
          createdAt: created,
          updatedAt: updated,
          firstResponseAt: '',
          firstResponseDue: due.firstResponseDue,
          resolutionDue: due.resolutionDue,
          resolvedAt: status === 'RESOLVED' || status === 'CLOSED' ? resolvedAt || updated : '',
          closedAt: status === 'CLOSED' ? resolvedAt || updated : '',
          sourceUrl: 'https://' + Jira.conf().site + '/browse/' + key,
          autoRules: [],
          gmailThreadId: '',
          refs: [],
          mergedInto: '',
          slaNotified: true, // don't send a pile of overdue reminders for old tickets
          lastReplyBy: 'REQUESTER',
          slaOverride: '',
        });
        Db.table('Messages').insert({
          id: Db.newId(),
          ticketId: ticket.id,
          createdAt: created,
          authorEmail: requester.email,
          authorName: requester.name,
          internal: false,
          channel: 'JIRA',
          body: description || '(no description)',
          emailMessageId: '',
          attachments: [],
        });
      }

      // Comments, oldest first. Internal notes stay internal.
      const msgs = [];
      let firstResponse = '';
      let lastBy = existing ? existing.lastReplyBy : 'REQUESTER';
      for (const c of comments) {
        const internal = (c.properties || []).some((p) => p.key === 'sd.public.comment' && p.value && p.value.internal === true) || c.jsdPublic === false;
        const isRequester = c.author && f.reporter && c.author.accountId === f.reporter.accountId;
        const email = isRequester ? requester.email : Jira.email(c.author, '');
        const at = new Date(c.created).toISOString();
        if (!internal && !isRequester && !firstResponse) firstResponse = at;
        if (!internal) lastBy = isRequester ? 'REQUESTER' : 'AGENT';
        msgs.push(
          Db.table('Messages').insert({
            id: Db.newId(),
            ticketId: ticket.id,
            createdAt: at,
            authorEmail: email,
            authorName: (c.author && c.author.displayName) || email || 'Jira user',
            internal,
            channel: 'JIRA',
            body: Jira.text(c.renderedBody, typeof c.body === 'string' ? c.body : '') || '(empty comment)',
            emailMessageId: '',
            attachments: [],
          }),
        );
      }

      // Files go on the comment posted closest after the upload, else the first message.
      let saved = 0;
      const missing = [];
      if (!existing) {
        const first = Db.table('Messages').filter((m) => m.ticketId === ticket.id).sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))[0];
        for (const b of blobs) {
          if (b.error) {
            missing.push(b.meta.filename);
            continue;
          }
          const at = new Date(b.meta.created).getTime();
          const host = msgs.find((m) => Math.abs(new Date(m.createdAt).getTime() - at) < 5 * 60000) || first;
          const rec = Files.save(ticket.id, b.blob);
          Db.table('Messages').update(host.id, { attachments: (host.attachments || []).concat([rec]) });
          saved++;
        }
      }

      const patch = { lastReplyBy: lastBy };
      if (firstResponse && !ticket.firstResponseAt) patch.firstResponseAt = firstResponse;
      Db.table('Tickets').update(ticket.id, patch);
      Tickets.logEvent(ticket.id, '', 'imported', { from: 'Jira', key, comments: comments.length, files: saved, missing });
      return { result: existing ? 'matched' : 'imported', files: saved };
    });
  },

  tags(existing, labels) {
    const out = (existing || []).slice();
    for (const l of ['jira'].concat(labels || [])) {
      const v = String(l).toLowerCase();
      if (out.indexOf(v) < 0) out.push(v);
    }
    return out;
  },
};

/** Trigger: keeps a running Jira import going, a few minutes at a time. */
function jiraImportContinue() {
  if (!Web.runningAsScriptAccount()) return { skipped: 'wrong account' };
  const st = Jira.state();
  if (st.status !== 'running') {
    Jira.stopTrigger();
    return st;
  }
  return Jira.run();
}
