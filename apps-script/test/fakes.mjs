// In-memory stand-ins for the Google Apps Script services the help desk uses, so the real
// source files can run under Node. Only the subset of each API that the code calls is implemented.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SRC = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'src');

const toSigned = (buf) => Array.from(buf, (b) => (b > 127 ? b - 256 : b));
const toBuf = (bytes) => (typeof bytes === 'string' ? Buffer.from(bytes, 'utf8') : Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b))));

class Blob {
  constructor(bytes, type, name) {
    this.buf = toBuf(bytes);
    this.type = type || null;
    this.name = name || null;
  }
  getBytes() {
    return toSigned(this.buf);
  }
  getName() {
    return this.name;
  }
  setName(n) {
    this.name = n;
    return this;
  }
  getContentType() {
    return this.type;
  }
  getDataAsString(charset) {
    const cs = String(charset || 'utf-8').toLowerCase();
    if (cs === 'iso-8859-1' || cs === 'latin1' || cs === 'windows-1252') return this.buf.toString('latin1');
    return this.buf.toString('utf8');
  }
}

class Range {
  constructor(sheet, r, c, nr, nc) {
    Object.assign(this, { sheet, r, c, nr, nc });
  }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = this.sheet.data[this.r - 1 + i] || [];
      const vals = [];
      for (let j = 0; j < this.nc; j++) vals.push(row[this.c - 1 + j] ?? '');
      out.push(vals);
    }
    return out;
  }
  setValues(values) {
    if (values.length !== this.nr || values.some((v) => v.length !== this.nc)) throw new Error('Range size mismatch');
    values.forEach((row, i) => {
      const target = (this.sheet.data[this.r - 1 + i] ||= []);
      row.forEach((v, j) => {
        if (typeof v === 'string' && v.startsWith('=')) throw new Error('Formula written to sheet: ' + v);
        target[this.c - 1 + j] = typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v;
      });
    });
    return this;
  }
  setNumberFormat() {
    return this;
  }
}

class Sheet {
  constructor(name) {
    this.name = name;
    this.data = [];
  }
  getName() {
    return this.name;
  }
  getRange(r, c, nr = 1, nc = 1) {
    if (r < 1 || c < 1 || nr < 1 || nc < 1) throw new Error('Bad range');
    return new Range(this, r, c, nr, nc);
  }
  getLastRow() {
    for (let i = this.data.length - 1; i >= 0; i--) if ((this.data[i] || []).some((v) => v !== '' && v != null)) return i + 1;
    return 0;
  }
  getLastColumn() {
    return Math.max(0, ...this.data.map((r) => (r || []).length));
  }
  getMaxRows() {
    return 1000;
  }
  setFrozenRows() {}
  deleteRow(n) {
    this.data.splice(n - 1, 1);
  }
}

class Spreadsheet {
  constructor(name) {
    this.id = 'ss_' + crypto.randomUUID();
    this.name = name;
    this.sheets = [new Sheet('Sheet1')];
  }
  getId() {
    return this.id;
  }
  getUrl() {
    return 'https://docs.google.com/spreadsheets/d/' + this.id;
  }
  getSheetByName(n) {
    return this.sheets.find((s) => s.name === n) || null;
  }
  insertSheet(n) {
    const s = new Sheet(n);
    this.sheets.push(s);
    return s;
  }
  getSheets() {
    return this.sheets.slice();
  }
  deleteSheet(s) {
    this.sheets = this.sheets.filter((x) => x !== s);
  }
}

/** A fake Gmail mailbox for the help desk account. */
export class FakeGmail {
  constructor(address) {
    this.address = address;
    this.messages = new Map();
    this.labels = [];
    this.sent = [];
    this.attachments = new Map();
    this.n = 0;
  }
  b64(s) {
    return Buffer.from(s).toString('base64url');
  }
  /** Put a message in the inbox. opts: {from, to, cc, subject, text, html, messageId, inReplyTo, references, headers{}, attachments[{filename, mimeType, content, inline}], threadId} */
  deliver(opts) {
    const id = 'm' + ++this.n;
    const threadId = opts.threadId || 't' + this.n;
    const headers = [
      { name: 'From', value: opts.from },
      { name: 'To', value: opts.to || this.address },
      { name: 'Subject', value: opts.subject ?? '' },
      { name: 'Message-ID', value: opts.messageId || `<${id}.${Date.now()}@mail.example.com>` },
    ];
    if (opts.cc) headers.push({ name: 'Cc', value: opts.cc });
    if (opts.deliveredTo) headers.push({ name: 'Delivered-To', value: opts.deliveredTo });
    if (opts.inReplyTo) headers.push({ name: 'In-Reply-To', value: opts.inReplyTo });
    if (opts.references) headers.push({ name: 'References', value: opts.references });
    for (const [k, v] of Object.entries(opts.headers || {})) headers.push({ name: k, value: v });
    const textPart = { mimeType: 'text/plain', headers: [{ name: 'Content-Type', value: `text/plain; charset="${opts.charset || 'UTF-8'}"` }], body: { size: 1, data: Buffer.from(opts.text ?? '', opts.charset === 'ISO-8859-1' ? 'latin1' : 'utf8').toString('base64url') } };
    const parts = [textPart];
    if (opts.html) parts.push({ mimeType: 'text/html', headers: [{ name: 'Content-Type', value: 'text/html; charset=UTF-8' }], body: { size: 1, data: this.b64(opts.html) } });
    const alt = { mimeType: 'multipart/alternative', headers: [], body: { size: 0 }, parts };
    const atts = (opts.attachments || []).map((a, i) => {
      const attId = `${id}-a${i}`;
      const buf = Buffer.from(a.content);
      this.attachments.set(attId, buf.toString('base64url'));
      return {
        mimeType: a.mimeType,
        filename: a.filename,
        headers: [{ name: 'Content-Disposition', value: a.inline ? 'inline' : `attachment; filename="${a.filename}"` }, ...(a.inline ? [{ name: 'Content-ID', value: '<img1>' }] : [])],
        body: { size: buf.length, attachmentId: attId },
      };
    });
    const payload = atts.length ? { mimeType: 'multipart/mixed', headers, body: { size: 0 }, parts: [alt, ...atts] } : { ...alt, headers };
    const msg = { id, threadId, labelIds: ['INBOX', 'UNREAD'], payload };
    this.messages.set(id, msg);
    return msg;
  }
  service() {
    const self = this;
    return {
      Users: {
        Settings: { SendAs: { list: () => ({ sendAs: self.sendAs || [{ sendAsEmail: self.address, isPrimary: true }] }) } },
        Labels: {
          list: () => ({ labels: self.labels.slice() }),
          create: (res) => {
            const l = { id: 'Label_' + (self.labels.length + 1), name: res.name };
            self.labels.push(l);
            return l;
          },
        },
        Messages: {
          list(user, opts) {
            const q = opts.q || '';
            const excluded = (/-label:(\S+)/.exec(q) || [])[1];
            const excludedId = excluded && self.labels.find((l) => l.name.toLowerCase().replace(/[\/\s]+/g, '-') === excluded)?.id;
            const addr = (/\{deliveredto:(\S+)/.exec(q) || [])[1];
            const header = (m, n) => (m.payload.headers || []).filter((h) => h.name.toLowerCase() === n).map((h) => h.value.toLowerCase()).join(' ');
            const addressed = (m) => ['to', 'cc', 'delivered-to'].some((n) => header(m, n).includes(addr));
            const hits = [...self.messages.values()]
              .filter((m) => (!q.includes('in:inbox') || m.labelIds.includes('INBOX')) && !(excludedId && m.labelIds.includes(excludedId)))
              .filter((m) => !addr || (addressed(m) && !m.labelIds.includes('SENT')))
              .reverse()
              .slice(0, opts.maxResults || 100);
            return hits.length ? { messages: hits.map((m) => ({ id: m.id, threadId: m.threadId })) } : {};
          },
          get(user, id, opts) {
            const m = self.messages.get(id);
            if (!m) throw new Error('Not found: ' + id);
            return JSON.parse(JSON.stringify(m));
          },
          modify(res, user, id) {
            const m = self.messages.get(id);
            m.labelIds = m.labelIds.filter((l) => !(res.removeLabelIds || []).includes(l)).concat(res.addLabelIds || []);
            return m;
          },
          send(res) {
            const raw = Buffer.from(res.raw, 'base64url').toString('utf8');
            if (/^Message-ID:/im.test(raw)) throw new Error('Gmail sets Message-ID itself');
            const id = 's' + ++self.n;
            const threadId = res.threadId || 'st' + self.n;
            const messageId = `<sent-${id}@mail.gmail.com>`;
            self.messages.set(id, { id, threadId, labelIds: ['SENT'], payload: { mimeType: 'text/plain', headers: [{ name: 'Message-ID', value: messageId }], body: {} } });
            self.sent.push({ id, threadId, raw, messageId, parsed: parseMime(raw) });
            return { id, threadId };
          },
          Attachments: {
            get: (user, msgId, attId) => ({ data: self.attachments.get(attId) }),
          },
        },
      },
    };
  }
}

/** Minimal MIME reader for assertions on sent mail. */
export function parseMime(raw) {
  const [head] = raw.split(/\r\n\r\n/);
  const headers = {};
  for (const line of head.split(/\r\n/)) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).toLowerCase()] = line.slice(i + 1).trim();
  }
  const decodeWord = (v) => v.replace(/=\?UTF-8\?B\?([^?]+)\?=/g, (_, b) => Buffer.from(b, 'base64').toString('utf8'));
  const parts = [];
  const re = /Content-Type: ([^;\r\n]+)[^\r\n]*(?:\r\nContent-Disposition: [^\r\n]*filename="([^"]*)")?\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)(?=\r\n--)/g;
  let m;
  while ((m = re.exec(raw))) parts.push({ type: m[1], filename: m[2] ? decodeWord(m[2]) : null, content: Buffer.from(m[3].replace(/\r\n/g, ''), 'base64') });
  const text = parts.find((p) => p.type === 'text/plain')?.content.toString('utf8') ?? '';
  return { headers, subject: decodeWord(headers.subject || ''), text, parts, attachments: parts.filter((p) => p.filename) };
}

/** Load all src/*.js into a fresh context with fake services. */
export function loadHelpdesk({ mailbox = 'helpdesk@beth-tikvah.org', user = mailbox } = {}) {
  const props = new Map();
  const spreadsheets = new Map();
  const files = new Map();
  const triggers = [];
  const gmail = new FakeGmail(mailbox);
  const state = { shared: [], activeUser: user, errors: [] };

  const ctx = {
    console: { log() {}, warn() {}, error: (...a) => state.errors?.push(a.join(' ')) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => props.set(k, String(v)),
        deleteProperty: (k) => props.delete(k),
        getProperties: () => Object.fromEntries(props),
      }),
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => state.activeUser || '' }),
      getEffectiveUser: () => ({ getEmail: () => mailbox }),
      getScriptTimeZone: () => 'America/Chicago',
    },
    SpreadsheetApp: {
      create(name) {
        const ss = new Spreadsheet(name);
        spreadsheets.set(ss.id, ss);
        return ss;
      },
      openById: (id) => spreadsheets.get(id),
      flush() {},
    },
    DriveApp: {
      createFolder: (name) => ({ getId: () => 'folder1', name }),
      getFolderById: (id) => ({
        addEditor: (e) => state.shared.push([id, e]),
        createFile(blob) {
          const id = 'file' + (files.size + 1);
          files.set(id, blob);
          return { getId: () => id };
        },
      }),
      getFileById: (id) => {
        return { getBlob: () => files.get(id), addEditor: (e) => state.shared.push([id, e]), getThumbnail: () => null };
      },
    },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      getUuid: () => crypto.randomUUID(),
      base64Encode: (v) => toBuf(v).toString('base64'),
      base64Decode: (s) => toSigned(Buffer.from(s, 'base64')),
      base64EncodeWebSafe: (v) => toBuf(v).toString('base64url') + '='.repeat((4 - (toBuf(v).toString('base64url').length % 4)) % 4),
      base64DecodeWebSafe: (s) => toSigned(Buffer.from(s, 'base64url')),
      newBlob: (bytes, type, name) => new Blob(bytes, type, name),
      computeHmacSha256Signature: (value, key) => toSigned(crypto.createHmac('sha256', key).update(value).digest()),
      formatDate: (d, tz, fmt) => {
        const [y, m, day] = new Date(d).toLocaleDateString('en-CA', { timeZone: tz }).split('-');
        return fmt.replace('yyyy', y).replace('yy', y.slice(2)).replace('MM', m).replace('dd', day);
      },
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    ScriptApp: {
      getService: () => ({ getUrl: () => 'https://script.google.com/a/macros/beth-tikvah.org/s/DEPLOY/exec' }),
      getScriptId: () => 'SCRIPT_ID',
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: (t) => triggers.splice(triggers.indexOf(t), 1),
      newTrigger(fn) {
        const b = { timeBased: () => b, everyMinutes: () => b, everyHours: () => b, create: () => triggers.push({ getHandlerFunction: () => fn }) };
        return b;
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (content) => ({ content, setMimeType() { return this; } }),
    },
    Gmail: gmail.service(),
  };
  vm.createContext(ctx);
  for (const f of fs.readdirSync(SRC).filter((f) => f.endsWith('.js')).sort()) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f });
  }
  const g = (expr) => vm.runInContext(expr, ctx);
  return {
    g,
    ctx,
    gmail,
    props,
    files,
    triggers,
    spreadsheet: () => spreadsheets.get(props.get('SPREADSHEET_ID')),
    as(email) {
      state.activeUser = email;
      g('Db.reset(); Settings._cache = null;');
    },
    /** Call the API the way the web page does. */
    api: (method, args) => JSON.parse(JSON.stringify(ctx.apiCall(method, args))),
    state,
  };
}
