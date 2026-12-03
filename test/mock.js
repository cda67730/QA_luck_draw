// 以記憶體模擬 Apps Script 服務，用來測試 Code.gs
const fs = require('fs');
const vm = require('vm');

function makeEnv(initialSheets, opts = {}) {
  const sheets = {};
  function mkSheet(name, rows) {
    const data = rows.map(r => r.slice());
    const sh = {
      _data: data,
      getName: () => name,
      getDataRange() {
        const w = Math.max(1, ...data.map(r => r.length));
        return rangeOf(1, 1, Math.max(data.length, 1), w);
      },
      getRange(r, c, nr = 1, nc = 1) {
        if (typeof r === 'string') return { setNumberFormat() { return this; } };
        return rangeOf(r, c, nr, nc);
      },
      appendRow(vals) { data.push(vals.slice()); },
      getLastRow() {
        let last = 0;
        data.forEach((row, i) => { if (row.some(v => v !== '' && v !== null && v !== undefined)) last = i + 1; });
        return last;
      },
      getLastColumn() { return Math.max(0, ...data.map(r => r.length)); },
      setFrozenRows() {},
    };
    function cell(r, c) {
      while (data.length < r) data.push([]);
      const row = data[r - 1];
      while (row.length < c) row.push('');
      return row;
    }
    function rangeOf(r, c, nr, nc) {
      return {
        getValues() {
          const out = [];
          for (let i = 0; i < nr; i++) {
            const row = [];
            for (let j = 0; j < nc; j++) {
              const v = data[r - 1 + i] ? data[r - 1 + i][c - 1 + j] : '';
              row.push(v === undefined || v === null ? '' : v);
            }
            out.push(row);
          }
          return out;
        },
        getValue() { return this.getValues()[0][0]; },
        setValue(v) { cell(r, c)[c - 1] = v; return this; },
        setValues(vs) { vs.forEach((row, i) => row.forEach((v, j) => { cell(r + i, c + j)[c + j - 1] = v; })); return this; },
        clearContent() { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) if (data[r - 1 + i]) cell(r + i, c + j)[c + j - 1] = ''; return this; },
        setFontWeight() { return this; },
        setNumberFormat() { return this; },
        getRow: () => r, getNumRows: () => nr,
      };
    }
    sheets[name] = sh;
    return sh;
  }
  Object.keys(initialSheets).forEach(n => mkSheet(n, initialSheets[n]));

  const cacheStore = {};
  const props = {};
  let clock = 1_000_000;
  const env = {
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: n => sheets[n] || null,
        getName: () => '測試試算表', getId: () => 'TESTID',
        insertSheet: n => mkSheet(n, []),
      }),
      getUi: () => ({ alert: () => 'OK', Button: { OK: 'OK' }, ButtonSet: {} }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: k => (k in cacheStore ? cacheStore[k] : null),
        put: (k, v) => { if (String(v).length > 100000) throw new Error('cache value too big'); cacheStore[k] = String(v); },
        remove: k => { delete cacheStore[k]; },
        removeAll: ks => ks.forEach(k => delete cacheStore[k]),
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (k in props ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
        deleteProperty: k => { delete props[k]; },
      }),
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    Utilities: {
      getUuid: () => require('crypto').randomUUID(),
      sleep: ms => { if (opts.realClock) { const t = Date.now() + ms; while (Date.now() < t) {} } else clock += ms; },
    },
    ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }) },
    HtmlService: {},
    Date: opts.realClock ? Date : class extends Date {
      constructor(...a) { if (a.length) super(...a); else super(clock); }
      static now() { return clock; }
    },
    Math, JSON, String, Number, Object, Array, parseInt, isNaN, Error,
    console,
  };
  env._sheets = sheets;
  env._cache = cacheStore;
  env._props = props;
  env._tick = ms => { clock += ms; };
  vm.createContext(env);
  vm.runInContext(fs.readFileSync(__dirname + '/../src/Code.gs', 'utf8'), env, { filename: 'Code.gs' });
  return env;
}

module.exports = { makeEnv };
