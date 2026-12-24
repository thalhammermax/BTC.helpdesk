/**
 * Request types: configurable forms (e.g. "Access request") that people pick in the portal.
 * Each type has fields (shown or hidden by conditions on earlier answers), logic rules that set
 * priority / team / assignee / tags / CC from the answers, and task templates that become a checklist
 * on the ticket for agents to work through.
 *
 * A condition list ("when") looks like {match: 'all'|'any', when: [{field, op, value}]}.
 * The same evaluator runs in the browser (App.html → Logic) so the form shows and hides fields live.
 */
const Logic = {
  OPS: ['equals', 'notEquals', 'includes', 'notIncludes', 'isSet', 'isNotSet', 'withinDays', 'greaterThan', 'lessThan'],

  isEmpty(v) {
    return v == null || v === '' || v === false || (Array.isArray(v) && !v.length);
  },

  /** One condition against the answers. Hidden fields count as empty. */
  test(c, answers, today) {
    const v = answers[c.field];
    const want = String(c.value == null ? '' : c.value).trim().toLowerCase();
    const str = Array.isArray(v) ? '' : String(v == null ? '' : v).trim().toLowerCase();
    switch (c.op) {
      case 'equals':
        return Array.isArray(v) ? v.length === 1 && String(v[0]).toLowerCase() === want : v === true ? want === 'yes' || want === 'true' : str === want;
      case 'notEquals':
        return !Logic.test(Object.assign({}, c, { op: 'equals' }), answers, today);
      case 'includes':
        return Array.isArray(v) ? v.some((x) => String(x).toLowerCase() === want) : !!want && str.indexOf(want) >= 0;
      case 'notIncludes':
        return !Logic.test(Object.assign({}, c, { op: 'includes' }), answers, today);
      case 'isSet':
        return !Logic.isEmpty(v);
      case 'isNotSet':
        return Logic.isEmpty(v);
      case 'withinDays': {
        // a date that is today or within the next N days (or already past)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
        const days = (Date.parse(str + 'T00:00:00Z') - Date.parse(today + 'T00:00:00Z')) / 86400000;
        return days <= Number(c.value || 0);
      }
      case 'greaterThan':
        return str !== '' && Number(str) > Number(c.value);
      case 'lessThan':
        return str !== '' && Number(str) < Number(c.value);
      default:
        return false;
    }
  },

  /** Does a condition group pass? An empty group always passes. */
  passes(group, answers, today) {
    const list = (group && group.when) || [];
    if (!list.length) return true;
    return group.match === 'any' ? list.some((c) => Logic.test(c, answers, today)) : list.every((c) => Logic.test(c, answers, today));
  },

  /**
   * Answers with hidden fields removed, in field order (a field can only depend on earlier ones).
   * A section's condition hides every question in it, up to the next section.
   */
  visibleAnswers(fields, raw, today) {
    const out = {};
    let sectionOn = true;
    for (const f of fields) {
      if (f.type === 'heading') {
        sectionOn = Logic.passes(f.showIf, out, today);
        continue;
      }
      if (f.type === 'paragraph') continue;
      if (sectionOn && Logic.passes(f.showIf, out, today)) out[f.key] = raw[f.key];
    }
    return out;
  },

  /** Which items (questions, sections, info text) are on screen for these answers. */
  shown(fields, raw, today) {
    const answers = Logic.visibleAnswers(fields, raw, today);
    const on = {};
    let sectionOn = true;
    for (const f of fields) {
      if (f.type === 'heading') sectionOn = Logic.passes(f.showIf, answers, today);
      on[f.key] = f.type === 'heading' ? sectionOn : sectionOn && Logic.passes(f.showIf, answers, today);
    }
    return on;
  },
};

const Forms = {
  FIELD_TYPES: ['text', 'textarea', 'email', 'phone', 'url', 'number', 'date', 'time', 'select', 'radio', 'multiselect', 'checkbox', 'yesno', 'heading', 'paragraph'],
  CHOICE_TYPES: ['select', 'radio', 'multiselect'],
  NO_INPUT: ['heading', 'paragraph'],

  today() {
    return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  },

  all() {
    return Db.table('RequestTypes')
      .all()
      .slice()
      .sort((a, b) => (a.position || 0) - (b.position || 0) || String(a.name).localeCompare(String(b.name)));
  },

  get(id) {
    const t = Db.table('RequestTypes').get(id);
    if (!t) throw new Error('That request type no longer exists.');
    return t;
  },

  /** Can this person submit this type? Staff always can; otherwise everyone, or only the listed people/domains. */
  canUse(user, type) {
    if (!type.enabled) return false;
    if (Users.isStaff(user)) return true;
    const list = type.audience || [];
    if (!list.length) return true;
    const email = user.email;
    return list.some((x) => x === email || (x.charAt(0) === '@' && email.slice(-x.length) === x));
  },

  /** What the portal needs to draw the form (no internal rules or tasks). */
  publicView(t) {
    return { id: t.id, name: t.name, description: t.description, icon: t.icon || '📋', fields: t.fields || [] };
  },

  available(user) {
    return Forms.all()
      .filter((t) => Forms.canUse(user, t))
      .map(Forms.publicView);
  },

  slug(label, taken) {
    let base = String(label || 'field')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 30) || 'field';
    if (/^\d/.test(base)) base = 'f_' + base;
    let key = base;
    for (let i = 2; taken.indexOf(key) >= 0; i++) key = base + '_' + i;
    return key;
  },

  cleanGroup(g, knownKeys, where) {
    const when = ((g && g.when) || [])
      .filter((c) => c && c.field)
      .map((c) => {
        if (knownKeys.indexOf(c.field) < 0) throw new Error(where + ': a condition refers to a field that comes later or doesn’t exist.');
        if (Logic.OPS.indexOf(c.op) < 0) throw new Error(where + ': unknown condition “' + c.op + '”.');
        return { field: c.field, op: c.op, value: Array.isArray(c.value) ? c.value.join(', ') : String(c.value == null ? '' : c.value).slice(0, 200) };
      });
    return { match: g && g.match === 'any' ? 'any' : 'all', when };
  },

  /** Validate and normalise a request type from the editor. */
  clean(a) {
    const name = String(a.name || '').trim();
    if (!name) throw new Error('Give the request type a name.');
    const keys = [];
    const inputSoFar = [];
    const fields = (a.fields || []).map((f, i) => {
      const type = Forms.FIELD_TYPES.indexOf(f.type) >= 0 ? f.type : 'text';
      const label = String(f.label || '').trim();
      if (!label) throw new Error('Field ' + (i + 1) + ' needs a label.');
      const key = f.key && /^[a-z][a-z0-9_]{0,40}$/.test(f.key) && keys.indexOf(f.key) < 0 ? f.key : Forms.slug(label, keys);
      const showIf = Forms.cleanGroup(f.showIf, inputSoFar.slice(), (type === 'heading' ? 'Section “' : 'Question “') + label + '”');
      keys.push(key);
      const input = Forms.NO_INPUT.indexOf(type) < 0;
      if (input) inputSoFar.push(key);
      const out = { key, label: label.slice(0, 300), type, required: input && !!f.required, help: String(f.help || '').slice(0, type === 'paragraph' ? 4000 : 1000), showIf };
      if (input) {
        out.placeholder = String(f.placeholder || '').slice(0, 200);
        out.width = f.width === 'half' ? 'half' : 'full';
        if (f.default != null && f.default !== '') out.default = Array.isArray(f.default) ? f.default.map(String) : String(f.default).slice(0, 500);
      }
      if (type === 'number' || type === 'date') {
        const lim = (v) => {
          v = String(v == null ? '' : v).trim();
          if (!v) return '';
          if (type === 'date' && v !== 'today' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error('“' + label + '”: date limits are yyyy-mm-dd or “today”.');
          if (type === 'number' && !isFinite(Number(v))) throw new Error('“' + label + '”: limits must be numbers.');
          return v;
        };
        out.min = lim(f.min);
        out.max = lim(f.max);
      }
      if (type === 'text' || type === 'textarea') out.maxLength = Math.max(0, Math.min(5000, Math.round(Number(f.maxLength)) || 0));
      if (Forms.CHOICE_TYPES.indexOf(type) >= 0) out.allowOther = !!f.allowOther;
      if (type === 'email') out.ccTicket = !!f.ccTicket;
      if (Forms.CHOICE_TYPES.indexOf(type) >= 0) {
        out.options = (Array.isArray(f.options) ? f.options : String(f.options || '').split('\n'))
          .map((o) => String(o).trim())
          .filter((o, j, arr) => o && arr.indexOf(o) === j)
          .slice(0, 100);
        if (!out.options.length) throw new Error('Field “' + label + '” needs at least one option.');
      }
      return out;
    });
    const inputKeys = fields.filter((f) => Forms.NO_INPUT.indexOf(f.type) < 0).map((f) => f.key);
    const email = (e) => {
      const v = Users.normalize(e);
      if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error('Not a valid email address: ' + e);
      return v;
    };
    const prio = (p) => (HD.PRIORITIES.indexOf(p) >= 0 ? p : '');
    // Answer codes like {first_name} can be used in the subject, description, tags, CC and task names.
    const codes = inputKeys.concat(Forms.EXTRA_CODES);
    const checkCodes = (text, where) => {
      String(text || '').replace(/\{([a-z0-9_]+)\}/g, (m, k) => {
        if (codes.indexOf(k) < 0) throw new Error(where + ': {' + k + '} isn’t an answer code in this form.');
        return m;
      });
      return text;
    };
    const tplEmail = (e, where) => (/\{[a-z0-9_]+\}/.test(e) ? checkCodes(String(e).trim(), where) : email(e));
    const tplTag = (t, where) => checkCodes(String(t).trim(), where);
    const rules = (a.rules || []).map((r, i) => ({
      name: String(r.name || 'Rule ' + (i + 1)).slice(0, 200),
      condition: Forms.cleanGroup(r.condition, inputKeys, 'Rule ' + (i + 1)),
      setPriority: prio(r.setPriority),
      setTeamId: String(r.setTeamId || ''),
      setAssignee: email(r.setAssignee || ''),
      addTags: Rules.parseList(r.addTags).map((t) => tplTag(t, 'Rule ' + (i + 1) + ' tags')),
      addWatchers: Rules.parseList(r.addWatchers).map((e) => tplEmail(e, 'Rule ' + (i + 1) + ' CC')),
    }));
    const tasks = (a.tasks || [])
      .filter((t) => String(t.title || '').trim())
      .map((t, i) => ({
        title: checkCodes(String(t.title).trim().slice(0, 300), 'Task ' + (i + 1)),
        assigneeEmail: email(t.assigneeEmail || ''),
        condition: Forms.cleanGroup(t.condition, inputKeys, 'Task ' + (i + 1)),
      }));
    const audience = Rules.parseList(a.audience).map((x) => {
      const v = x.toLowerCase();
      if (v.charAt(0) === '@' ? !/^@[a-z0-9.-]+\.[a-z]+$/.test(v) : !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error('“Who can use it” takes emails or @domain.org: ' + x);
      return v;
    });
    return {
      name: name.slice(0, 200),
      description: String(a.description || '').slice(0, 1000),
      icon: String(a.icon || '📋').slice(0, 4),
      enabled: a.enabled !== false,
      audience,
      watchers: Rules.parseList(a.watchers).map((e) => tplEmail(e, 'Always CC')),
      subjectTemplate: checkCodes(String(a.subjectTemplate || '').slice(0, 300), 'Subject'),
      descriptionTemplate: checkCodes(String(a.descriptionTemplate || '').slice(0, 5000), 'Description'),
      priority: prio(a.priority) || 'NORMAL',
      categoryId: String(a.categoryId || ''),
      teamId: String(a.teamId || ''),
      assigneeEmail: email(a.assigneeEmail || ''),
      tags: Rules.parseList(a.tags).map((t) => tplTag(t, 'Tags')),
      autoResolve: !!a.autoResolve,
      fields,
      rules,
      tasks,
    };
  },

  save(a) {
    const data = Forms.clean(a);
    const table = Db.table('RequestTypes');
    if (a.id) {
      if (!table.get(a.id)) throw new Error('Request type not found.');
      return table.update(a.id, data);
    }
    return table.insert(Object.assign({ id: Db.newId(), createdAt: Db.now(), position: Forms.all().length + 1 }, data));
  },

  /** Answer as text, for the ticket description, subjects and task titles. */
  format(f, v) {
    if (Logic.isEmpty(v)) return '';
    if (f.type === 'checkbox') return v ? 'Yes' : 'No';
    if (Array.isArray(v)) return v.join(', ');
    if (f.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return Utilities.formatDate(new Date(v + 'T12:00:00Z'), 'UTC', 'EEE, MMM d, yyyy');
    return String(v);
  },

  /** Codes every form has, besides its own answers. */
  EXTRA_CODES: ['form_name', 'submitter_name', 'submitter_email', 'answers', 'today'],

  fill(template, fields, answers, extra) {
    return String(template || '').replace(/\{([a-z0-9_]+)\}/g, (m, k) => {
      if (extra && k in extra) return extra[k];
      const f = fields.find((x) => x.key === k);
      return f ? Forms.format(f, answers[k]) : m;
    });
  },

  /** A filled tag template → tags (an answer with several values gives several tags). */
  tagsFrom(template, fields, answers, extra) {
    return Forms.fill(template, fields, answers, extra)
      .split(',')
      .map((t) => t.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9_\-.]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, ''))
      .filter(Boolean);
  },

  /** A filled CC template → valid email addresses only. */
  emailsFrom(template, fields, answers, extra) {
    return Forms.fill(template, fields, answers, extra)
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  },

  DEFAULT_DESCRIPTION: '{form_name} submitted by {submitter_name} <{submitter_email}>\n\n{answers}',

  /** Check the submitted answers against the form (types, options, required, visibility). */
  validate(type, raw) {
    raw = raw || {};
    const fields = type.fields || [];
    const typed = {};
    for (const f of fields) {
      if (Forms.NO_INPUT.indexOf(f.type) >= 0) continue;
      let v = raw[f.key];
      if (f.type === 'checkbox') v = v === true || v === 'true' || v === 'on' || v === 'yes';
      else if (f.type === 'multiselect')
        v = (Array.isArray(v) ? v : v ? [v] : [])
          .map((x) => String(x).trim().slice(0, 300))
          .filter((x, i, arr) => x && arr.indexOf(x) === i && ((f.options || []).indexOf(x) >= 0 || f.allowOther));
      else v = String(v == null ? '' : v).trim().slice(0, 5000);
      typed[f.key] = v;
    }
    const answers = Logic.visibleAnswers(fields, typed, Forms.today());
    for (const f of fields) {
      if (!(f.key in answers)) continue;
      const v = answers[f.key];
      if (f.required && Logic.isEmpty(v)) throw new Error('Please fill in “' + f.label + '”.');
      if (Logic.isEmpty(v)) continue;
      const L = '“' + f.label + '”';
      if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new Error(L + ' must be an email address.');
      if (f.type === 'phone' && !/^[+()\d\s.\-x]{7,25}$/i.test(v)) throw new Error(L + ' must be a phone number.');
      if (f.type === 'url' && !/^https?:\/\/\S+$/i.test(v)) throw new Error(L + ' must be a web address starting with http:// or https://');
      if (f.type === 'time' && !/^\d{2}:\d{2}$/.test(v)) throw new Error(L + ' must be a time.');
      if (f.type === 'yesno' && v !== 'Yes' && v !== 'No') throw new Error('Answer yes or no for ' + L + '.');
      if (f.type === 'date') {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(L + ' must be a date.');
        const lim = (x) => (x === 'today' ? Forms.today() : x);
        if (f.min && v < lim(f.min)) throw new Error(L + (f.min === 'today' ? ' can’t be in the past.' : ' must be on or after ' + f.min + '.'));
        if (f.max && v > lim(f.max)) throw new Error(L + (f.max === 'today' ? ' can’t be in the future.' : ' must be on or before ' + f.max + '.'));
      }
      if (f.type === 'number') {
        if (!isFinite(Number(v))) throw new Error(L + ' must be a number.');
        if (f.min !== '' && f.min != null && Number(v) < Number(f.min)) throw new Error(L + ' must be at least ' + f.min + '.');
        if (f.max !== '' && f.max != null && Number(v) > Number(f.max)) throw new Error(L + ' must be at most ' + f.max + '.');
      }
      if (f.maxLength && String(v).length > f.maxLength) throw new Error(L + ' can be at most ' + f.maxLength + ' characters.');
      if ((f.type === 'select' || f.type === 'radio') && (f.options || []).indexOf(v) < 0 && !f.allowOther) throw new Error('Choose one of the options for ' + L + '.');
    }
    return answers;
  },

  /** Create a ticket from a filled-in request form. */
  submit(user, a) {
    const type = Forms.get(a.typeId);
    if (!Forms.canUse(user, type)) throw new Error('You can’t submit this kind of request. Ask the help desk if you need it.');
    const answers = Forms.validate(type, a.answers);
    const fields = type.fields || [];
    const today = Forms.today();
    const lines = [];
    const on = Logic.shown(fields, answers, today);
    for (const f of fields) {
      if (f.type === 'paragraph') continue;
      if (f.type === 'heading') {
        if (on[f.key]) lines.push('', '— ' + f.label + ' —');
        continue;
      }
      if (f.key in answers && !Logic.isEmpty(answers[f.key])) lines.push(f.label + ': ' + Forms.format(f, answers[f.key]));
    }
    if (a.note && String(a.note).trim()) lines.push('', 'Notes: ' + String(a.note).trim());
    const extra = { form_name: type.name, submitter_name: user.name || user.email, submitter_email: user.email, answers: lines.join('\n').replace(/^\n+/, ''), today: Forms.format({ type: 'date' }, Forms.today()) };
    const description = Forms.fill(type.descriptionTemplate || Forms.DEFAULT_DESCRIPTION, fields, answers, extra).replace(/\n{3,}/g, '\n\n').trim() || type.name;

    let subject = Forms.fill(type.subjectTemplate, fields, answers, extra).replace(/\s+/g, ' ').trim();
    if (!subject) {
      const firstText = fields.find((f) => (f.type === 'text' || f.type === 'email') && answers[f.key]);
      subject = type.name + (firstText ? ': ' + answers[firstText.key] : '');
    }

    // Defaults, then each matching rule in order (later rules win).
    let priority = type.priority || 'NORMAL';
    let teamId = type.teamId || '';
    let assignee = type.assigneeEmail || '';
    const tags = [];
    const addTags = (list) => (list || []).forEach((t) => Forms.tagsFrom(t, fields, answers, extra).forEach((x) => tags.indexOf(x) < 0 && tags.push(x)));
    addTags(type.tags);
    const watchers = [];
    const addCc = (list) => (list || []).forEach((t) => Forms.emailsFrom(t, fields, answers, extra).forEach((x) => watchers.indexOf(x) < 0 && x !== user.email && watchers.push(x)));
    addCc(type.watchers);
    addCc(Rules.parseList(a.watchers));
    // Email answers marked "CC on the ticket" (e.g. the new person's personal email) follow the ticket.
    for (const f of type.fields || []) {
      const v = String(answers[f.key] || '').trim().toLowerCase();
      if (f.type === 'email' && f.ccTicket && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v !== user.email && watchers.indexOf(v) < 0) watchers.push(v);
    }
    const matched = [];
    for (const r of type.rules || []) {
      if (!Logic.passes(r.condition, answers, today)) continue;
      matched.push(r.name);
      if (r.setPriority) priority = r.setPriority;
      if (r.setTeamId) teamId = r.setTeamId;
      if (r.setAssignee) assignee = r.setAssignee;
      addTags(r.addTags);
      addCc(r.addWatchers);
    }
    // Route like the normal rules would: the team (or the default team), then the team's next agent.
    if (!assignee) {
      teamId = teamId || Settings.get().defaultTeamId || '';
      if (teamId) assignee = Assignment.pickTeamAgent(teamId) || '';
    }

    const ticket = Tickets.create({
      subject,
      description,
      requester: { email: user.email, name: user.name },
      channel: 'WEB',
      priority,
      forcePriority: priority,
      categoryId: type.categoryId || '',
      teamId,
      assigneeEmail: assignee,
      tags,
      watchers,
      files: (a.files || []).map(Files.fromUpload),
      actor: user.email,
      noKeywordRules: true,
      typeId: type.id,
      answers,
    });
    if (matched.length) Tickets.logEvent(ticket.id, '', 'form_rules', { rules: matched });

    const now = Db.now();
    let n = 0;
    for (const t of type.tasks || []) {
      if (!Logic.passes(t.condition, answers, today)) continue;
      Db.table('Tasks').insert({ id: Db.newId(), ticketId: ticket.id, title: Forms.fill(t.title, fields, answers, extra).replace(/\s+/g, ' ').trim().slice(0, 300), done: false, doneBy: '', doneAt: '', assigneeEmail: t.assigneeEmail || '', position: ++n, createdAt: now, createdBy: '' });
    }
    if (n) Tickets.logEvent(ticket.id, '', 'tasks_added', { count: n });
    return ticket;
  },

  /** A ready-to-use example, added the first time an admin opens Request types. */
  /** Fix codes in saved templates that point at a longer spelling of a real (shortened) answer code. */
  repairCodes() {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('REQUEST_TYPES_CODES_REPAIRED')) return;
    props.setProperty('REQUEST_TYPES_CODES_REPAIRED', '1');
    for (const t of Db.table('RequestTypes').all()) {
      const keys = (t.fields || []).filter((f) => Forms.NO_INPUT.indexOf(f.type) < 0).map((f) => f.key);
      const fix = (text) =>
        String(text || '').replace(/\{([a-z0-9_]+)\}/g, (m, k) => {
          if (keys.indexOf(k) >= 0 || Forms.EXTRA_CODES.indexOf(k) >= 0) return m;
          const real = keys.find((x) => k.indexOf(x) === 0);
          return real ? '{' + real + '}' : m;
        });
      const tasks = (t.tasks || []).map((x) => Object.assign({}, x, { title: fix(x.title) }));
      Db.table('RequestTypes').update(t.id, { tasks, subjectTemplate: fix(t.subjectTemplate) });
    }
  },

  /** One-time update of the example form made before "CC on the ticket" existed: CC the personal email. */
  migrate() {
    Forms.repairCodes();
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('REQUEST_TYPES_CC_MIGRATED')) return;
    props.setProperty('REQUEST_TYPES_CC_MIGRATED', '1');
    for (const t of Db.table('RequestTypes').all()) {
      const fields = t.fields || [];
      const f = fields.find((x) => x.key === 'personal_email' && x.type === 'email' && !('ccTicket' in x));
      if (!f) continue;
      f.ccTicket = true;
      if (f.help === 'Where we send their sign-in details.') f.help = 'They’ll be CC’d on this request, so they get its updates and their sign-in details.';
      Db.table('RequestTypes').update(t.id, { fields });
    }
  },

  seed() {
    const props = PropertiesService.getScriptProperties();
    if (props.getProperty('REQUEST_TYPES_SEEDED')) return;
    props.setProperty('REQUEST_TYPES_SEEDED', '1');
    if (Db.table('RequestTypes').all().length) return;
    const c = (field, op, value) => ({ match: 'all', when: [{ field, op, value: value || '' }] });
    Forms.save({
      name: 'Access request (new account)',
      icon: '🔑',
      description: 'For a new staff member, clergy, board member, volunteer or contractor who needs accounts or access. Fill this out on their behalf.',
      subjectTemplate: 'Access request: {first_name} {last_name} (starts {start_date})',
      priority: 'NORMAL',
      tags: 'access-request',
      fields: [
        { label: 'About the person', type: 'heading' },
        { label: 'First name', type: 'text', required: true },
        { label: 'Last name', type: 'text', required: true },
        { label: 'Role', type: 'select', required: true, options: 'Staff\nClergy\nBoard member\nVolunteer\nContractor' },
        { label: 'Job title', type: 'text' },
        { label: 'Department', type: 'select', options: 'Administration\nEducation\nFinance\nFacilities\nProgramming\nOther' },
        { label: 'Start date', type: 'date', required: true },
        { label: 'End date', type: 'date', help: 'When their access should end.', showIf: c('role', 'equals', 'Contractor') },
        { label: 'Personal email', type: 'email', required: true, ccTicket: true, help: 'They’ll be CC’d on this request, so they get its updates and their sign-in details.' },
        { label: 'Mobile phone', type: 'text' },
        { label: 'What they need', type: 'heading' },
        { label: 'Access needed', type: 'multiselect', required: true, options: 'Google account (email)\nShared drives\nBuilding / door access\nPhone extension\nLaptop or computer\nPrinting / copier code' },
        { label: 'Which shared drives?', type: 'textarea', required: true, showIf: c('access_needed', 'includes', 'Shared drives') },
        { label: 'Same access as (existing person)', type: 'text', help: 'Optional: someone whose access they should copy.', showIf: c('access_needed', 'includes', 'Shared drives') },
        { label: 'Which doors / hours?', type: 'text', showIf: c('access_needed', 'includes', 'Building / door access') },
        { key: 'laptop', label: 'New laptop or reuse an existing one?', type: 'select', options: 'New\nReuse existing', showIf: c('access_needed', 'includes', 'Laptop or computer') },
        { label: 'Anything else we should know?', type: 'textarea' },
      ],
      rules: [
        { name: 'Starts within 3 days → High', condition: c('start_date', 'withinDays', '3'), setPriority: 'HIGH', addTags: 'urgent-start' },
        { name: 'Contractor', condition: c('role', 'equals', 'Contractor'), addTags: 'contractor' },
      ],
      tasks: [
        { title: 'Create Google account for {first_name} {last_name}', condition: c('access_needed', 'includes', 'Google account (email)') },
        { title: 'Add {first_name} to the right Google groups', condition: c('access_needed', 'includes', 'Google account (email)') },
        { title: 'Share drives: {which_shared_drives}', condition: c('access_needed', 'includes', 'Shared drives') },
        { title: 'Set up door access ({which_doors_hours})', condition: c('access_needed', 'includes', 'Building / door access') },
        { title: 'Assign a phone extension', condition: c('access_needed', 'includes', 'Phone extension') },
        { title: 'Prepare laptop ({laptop})', condition: c('access_needed', 'includes', 'Laptop or computer') },
        { title: 'Set up printing / copier code', condition: c('access_needed', 'includes', 'Printing / copier code') },
        { title: 'Set access end date ({end_date})', condition: c('role', 'equals', 'Contractor') },
        { title: 'Send sign-in details to {personal_email} (use a password link)' },
      ],
    });
  },
};

/** Checklist items on a ticket. */
const Tasks = {
  of(ticketId) {
    return Db.table('Tasks')
      .filter((t) => Number(t.ticketId) === Number(ticketId))
      .slice()
      .sort((a, b) => (a.position || 0) - (b.position || 0) || (a.createdAt < b.createdAt ? -1 : 1));
  },

  view(t) {
    return { id: t.id, title: t.title, done: !!t.done, doneBy: t.doneBy, doneByName: t.doneBy ? Users.displayName(t.doneBy) : '', doneAt: t.doneAt, assigneeEmail: t.assigneeEmail, assigneeName: t.assigneeEmail ? Users.displayName(t.assigneeEmail) : '' };
  },

  summary(ticketId) {
    const list = Tasks.of(ticketId);
    return { total: list.length, done: list.filter((t) => t.done).length };
  },

  add(user, a) {
    const ticket = Tickets.get(a.ticketId);
    const title = String(a.title || '').trim();
    if (!title) throw new Error('Write the task first.');
    const list = Tasks.of(ticket.id);
    Db.table('Tasks').insert({ id: Db.newId(), ticketId: ticket.id, title: title.slice(0, 300), done: false, doneBy: '', doneAt: '', assigneeEmail: Users.normalize(a.assigneeEmail || ''), position: list.length ? (list[list.length - 1].position || list.length) + 1 : 1, createdAt: Db.now(), createdBy: user.email });
    Tickets.logEvent(ticket.id, user.email, 'task_added', { title });
    Db.table('Tickets').update(ticket.id, { updatedAt: Db.now() });
  },

  update(user, a) {
    const task = Db.table('Tasks').get(a.id);
    if (!task) throw new Error('That task was removed.');
    const patch = {};
    if ('assigneeEmail' in a) patch.assigneeEmail = Users.normalize(a.assigneeEmail || '');
    if ('title' in a && String(a.title).trim()) patch.title = String(a.title).trim().slice(0, 300);
    if ('done' in a && !!a.done !== !!task.done) {
      patch.done = !!a.done;
      patch.doneBy = a.done ? user.email : '';
      patch.doneAt = a.done ? Db.now() : '';
      Tickets.logEvent(task.ticketId, user.email, a.done ? 'task_done' : 'task_reopened', { title: task.title });
    }
    Db.table('Tasks').update(task.id, patch);
    const ticket = Tickets.get(task.ticketId);
    Db.table('Tickets').update(ticket.id, { updatedAt: Db.now() });
    // All done → resolve, if the request type says so.
    if (patch.done && ticket.typeId && ['RESOLVED', 'CLOSED'].indexOf(ticket.status) < 0) {
      const type = Db.table('RequestTypes').get(ticket.typeId);
      const s = Tasks.summary(ticket.id);
      if (type && type.autoResolve && s.total && s.done === s.total) Tickets.update(ticket.id, user.email, { status: 'RESOLVED' });
    }
  },

  remove(user, a) {
    const task = Db.table('Tasks').get(a.id);
    if (!task) return;
    Db.table('Tasks').remove(task.id);
    Tickets.logEvent(task.ticketId, user.email, 'task_removed', { title: task.title });
  },
};
