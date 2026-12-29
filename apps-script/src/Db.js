/**
 * A small table layer over the "Helpdesk Data" spreadsheet. Each sheet is a table whose first
 * row holds column names; the first column is the key. Rows are cached per execution.
 */
const Db = {
  SCHEMA: {
    Tickets: {
      cols: ['id', 'subject', 'status', 'priority', 'channel', 'requesterEmail', 'requesterName', 'assigneeEmail', 'teamId', 'categoryId', 'tags', 'watchers', 'createdAt', 'updatedAt', 'firstResponseAt', 'firstResponseDue', 'resolutionDue', 'resolvedAt', 'closedAt', 'description', 'sourceUrl', 'autoRules', 'gmailThreadId', 'refs', 'mergedInto', 'slaNotified', 'lastReplyBy', 'slaOverride', 'externalKey', 'ref', 'typeId', 'answers', 'followUpAt', 'autoFired'],
      json: ['tags', 'watchers', 'refs', 'slaOverride', 'answers', 'autoFired'],
      num: ['id', 'mergedInto'],
      bool: ['slaNotified'],
    },
    Messages: {
      cols: ['id', 'ticketId', 'createdAt', 'authorEmail', 'authorName', 'internal', 'channel', 'body', 'emailMessageId', 'attachments'],
      json: ['attachments'],
      num: ['ticketId'],
      bool: ['internal'],
    },
    Events: { cols: ['id', 'ticketId', 'at', 'actor', 'type', 'data'], json: ['data'], num: ['ticketId'], bool: [] },
    Users: { cols: ['email', 'name', 'role', 'available', 'active', 'createdAt', 'lastSeenAt'], json: [], num: [], bool: ['available', 'active'] },
    Teams: { cols: ['id', 'name', 'strategy', 'members', 'lastAssigned', 'notifyEmail'], json: ['members'], num: [], bool: [] },
    Categories: { cols: ['id', 'name', 'position'], json: [], num: ['position'], bool: [] },
    Rules: {
      cols: ['id', 'name', 'enabled', 'position', 'matchField', 'matchMode', 'keywords', 'excludeKeywords', 'wholeWord', 'assignTeamId', 'assignAgentEmail', 'setPriority', 'setCategoryId', 'addTags', 'stopProcessing', 'hitCount', 'requesterEmails', 'slaFirstResponseHours', 'slaResolutionHours'],
      json: ['keywords', 'excludeKeywords', 'addTags', 'requesterEmails'],
      num: ['position', 'hitCount', 'slaFirstResponseHours', 'slaResolutionHours'],
      bool: ['enabled', 'wholeWord', 'stopProcessing'],
    },
    Automations: {
      cols: ['id', 'name', 'enabled', 'position', 'conditions', 'wait', 'waitFrom', 'actions', 'runCount', 'lastRunAt', 'lastError', 'createdAt'],
      json: ['conditions', 'actions'],
      num: ['position', 'wait', 'runCount'],
      bool: ['enabled'],
    },
    Canned: { cols: ['id', 'title', 'body', 'createdBy'], json: [], num: [], bool: [] },
    RequestTypes: {
      cols: ['id', 'name', 'description', 'icon', 'enabled', 'position', 'audience', 'watchers', 'subjectTemplate', 'priority', 'categoryId', 'teamId', 'assigneeEmail', 'tags', 'autoResolve', 'fields', 'rules', 'tasks', 'createdAt', 'descriptionTemplate'],
      json: ['audience', 'watchers', 'tags', 'fields', 'rules', 'tasks'],
      num: ['position'],
      bool: ['enabled', 'autoResolve'],
    },
    Tasks: { cols: ['id', 'ticketId', 'title', 'done', 'doneBy', 'doneAt', 'assigneeEmail', 'position', 'createdAt', 'createdBy'], json: [], num: ['ticketId', 'position'], bool: ['done'] },
    MailLog: { cols: ['id', 'at', 'gmailId', 'messageId', 'from', 'subject', 'status', 'ticketId', 'note'], json: [], num: [], bool: [] },
  },

  MAX_CELL: 49000,
  _ss: null,
  _tables: {},

  ss() {
    if (!Db._ss) {
      const id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID');
      if (!id) throw new Error('The help desk has not been set up yet. Run setup() from the Apps Script editor.');
      Db._ss = SpreadsheetApp.openById(id);
    }
    return Db._ss;
  },

  /** Forget cached rows (e.g. after acquiring a lock, another execution may have written). */
  reset() {
    Db._tables = {};
  },

  /** Create any missing sheets / columns. Safe to run repeatedly. */
  ensureSchema(ss) {
    for (const name of Object.keys(Db.SCHEMA)) {
      const cols = Db.SCHEMA[name].cols;
      let sh = ss.getSheetByName(name);
      if (!sh) {
        sh = ss.insertSheet(name);
        sh.getRange(1, 1, 1, cols.length).setValues([cols]);
        sh.setFrozenRows(1);
        sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@');
        continue;
      }
      const lastCol = sh.getLastColumn();
      const have = lastCol ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
      const missing = cols.filter((c) => have.indexOf(c) < 0);
      if (missing.length) {
        sh.getRange(1, have.length + 1, 1, missing.length).setValues([missing]);
        sh.getRange(1, have.length + 1, sh.getMaxRows(), missing.length).setNumberFormat('@');
      }
    }
  },

  table(name) {
    if (!Db._tables[name]) Db._tables[name] = new DbTable(name, Db.SCHEMA[name]);
    return Db._tables[name];
  },

  newId() {
    return Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  },

  now() {
    return new Date().toISOString();
  },

  /** Run fn while holding the script lock, with fresh data. */
  withLock(fn) {
    const lock = LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      Db.reset();
      Settings._cache = null;
      return fn();
    } finally {
      SpreadsheetApp.flush();
      lock.releaseLock();
    }
  },
};

class DbTable {
  constructor(name, schema) {
    this.name = name;
    this.schema = schema;
    this._rows = null;
    this._header = null;
  }

  sheet() {
    if (!this._sheet) {
      this._sheet = Db.ss().getSheetByName(this.name);
      if (!this._sheet) {
        // A table added in an update: create it on first use.
        Db.ensureSchema(Db.ss());
        this._sheet = Db.ss().getSheetByName(this.name);
      }
      if (!this._sheet) throw new Error('Missing sheet ' + this.name + '. Run setup() again.');
    }
    return this._sheet;
  }

  header() {
    if (!this._header) {
      const sh = this.sheet();
      let h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
      const missing = this.schema.cols.filter((c) => h.indexOf(c) < 0);
      if (missing.length) {
        // columns added by a newer version of the code
        sh.getRange(1, h.length + 1, 1, missing.length).setValues([missing]);
        sh.getRange(1, h.length + 1, sh.getMaxRows(), missing.length).setNumberFormat('@');
        h = h.concat(missing);
      }
      this._header = h;
    }
    return this._header;
  }

  decode(row) {
    const o = {};
    const h = this.header();
    for (let i = 0; i < h.length; i++) {
      const c = h[i];
      if (!c) continue;
      let v = row[i];
      if (v instanceof Date) v = v.toISOString();
      if (this.schema.json.indexOf(c) >= 0) {
        try {
          v = v === '' || v == null ? (c === 'data' ? {} : c === 'slaOverride' ? null : []) : JSON.parse(v);
        } catch (e) {
          v = [];
        }
      } else if (this.schema.num.indexOf(c) >= 0) v = v === '' || v == null ? null : Number(v);
      else if (this.schema.bool.indexOf(c) >= 0) v = v === true || String(v).toUpperCase() === 'TRUE';
      else v = v == null ? '' : String(v);
      o[c] = v;
    }
    return o;
  }

  encode(obj) {
    return this.header().map((c) => {
      let v = obj[c];
      if (v == null) return '';
      if (this.schema.json.indexOf(c) >= 0) v = JSON.stringify(v);
      else if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
      v = String(v);
      if (v.length > Db.MAX_CELL) v = v.slice(0, Db.MAX_CELL) + '\n[truncated]';
      // never let user text be interpreted as a formula
      if (/^[=+\-@]/.test(v) && this.schema.num.indexOf(c) < 0) v = "'" + v;
      return v;
    });
  }

  all() {
    if (!this._rows) {
      const sh = this.sheet();
      const n = sh.getLastRow() - 1;
      const width = this.header().length;
      const values = n > 0 ? sh.getRange(2, 1, n, width).getValues() : [];
      this._rows = [];
      for (let i = 0; i < values.length; i++) {
        if (values[i][0] === '' || values[i][0] == null) continue;
        const o = this.decode(values[i]);
        Object.defineProperty(o, '_row', { value: i + 2, writable: true, enumerable: false });
        this._rows.push(o);
      }
    }
    return this._rows;
  }

  keyOf(o) {
    return String(o[this.header()[0]]);
  }

  get(key) {
    const k = String(key).toLowerCase();
    return this.all().find((o) => this.keyOf(o).toLowerCase() === k) || null;
  }

  filter(fn) {
    return this.all().filter(fn);
  }

  insert(obj) {
    const sh = this.sheet();
    const rows = this.all();
    const rowNum = Math.max(sh.getLastRow(), 1) + 1;
    sh.getRange(rowNum, 1, 1, this.header().length).setValues([this.encode(obj)]);
    const copy = this.decode(this.encode(obj).map((v) => (typeof v === 'string' && v.charAt(0) === "'" ? v.slice(1) : v)));
    Object.defineProperty(copy, '_row', { value: rowNum, writable: true, enumerable: false });
    rows.push(copy);
    return copy;
  }

  update(key, patch) {
    const cur = this.get(key);
    if (!cur) throw new Error(this.name + ' ' + key + ' not found');
    Object.assign(cur, patch);
    this.sheet().getRange(cur._row, 1, 1, this.header().length).setValues([this.encode(cur)]);
    return cur;
  }

  remove(key) {
    const cur = this.get(key);
    if (!cur) return false;
    this.sheet().deleteRow(cur._row);
    this._rows = null;
    return true;
  }
}
