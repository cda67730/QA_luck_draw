// 本機測試伺服器：以 mock 環境執行 Code.gs，模擬 google.script.run
const http = require('http');
const fs = require('fs');
const path = require('path');
const { makeEnv } = require('./mock');
const { freshSheets } = require('./fixtures');

// 示範模式：node test/server.js --demo（或 npm run serve:demo），用初始化範例資料 + 示範作答
const DEMO = process.argv.includes('--demo') || process.env.DEMO === '1';
let g;
function init() {
  g = makeEnv(DEMO ? { '工作表1': [[]] } : freshSheets(), { realClock: true });
  g._props.HOST_KEY = 'testkey';
  g._props.WEBAPP_URL = 'http://localhost:8765/exec';
  if (DEMO) g.menuInit();
  g.generateTokens_(null);
  if (DEMO) g.buildDemo_();
  fs.writeFileSync(__dirname + '/tokens.json', JSON.stringify(g._sheets['名單']._data.slice(1).map(r => ({ emp: r[0], name: r[1], token: r[3] }))));
}
init();

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SHIM = `<script>
window.google = { script: { get run() { return mk(); } } };
function mk() {
  var ok = function(){}, fail = function(){};
  var p = new Proxy({}, { get: function (_, name) {
    if (name === 'withSuccessHandler') return function (f) { ok = f; return p; };
    if (name === 'withFailureHandler') return function (f) { fail = f; return p; };
    return function () {
      var args = Array.prototype.slice.call(arguments);
      fetch('/rpc', { method: 'POST', body: JSON.stringify({ fn: name, args: args }) })
        .then(function (r) { return r.json(); })
        .then(function (j) { if (j.error) fail(new Error(j.error)); else ok(j.result); }, fail);
    };
  }});
  return p;
}
</script>`;

function page(file, vars) {
  let html = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8');
  html = html.replace(/<\?= (\w+) \?>/g, (_, k) => esc(vars[k]));
  html = html.replace('https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js', '/lib/qr.js')
             .replace('https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js', '/lib/jszip.js');
  return html.replace('<head>', '<head>' + SHIM);
}

http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/__reset') { init(); res.setHeader('content-type', 'application/json'); return res.end('{"ok":true}'); }
  if (u.pathname === '/rpc') {
    let body = '';
    req.on('data', c => body += c);
    req.on('end', () => {
      const { fn, args } = JSON.parse(body);
      let out;
      try {
        if (!/^[a-zA-Z]+$/.test(fn) || typeof g[fn] !== 'function') throw new Error('no fn ' + fn);
        out = { result: JSON.parse(JSON.stringify(g[fn](...args) ?? null)) };
      } catch (e) { out = { error: e.message }; }
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(out));
    });
    return;
  }
  if (u.pathname === '/lib/qr.js') return res.end(fs.readFileSync(__dirname + '/../node_modules/qrcode-generator/qrcode.js'));
  if (u.pathname === '/lib/jszip.js') return res.end(fs.readFileSync(__dirname + '/../node_modules/jszip/dist/jszip.min.js'));
  if (u.pathname === '/sheets') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(g._sheets, (k, v) => k === '_data' || !k ? v : (typeof v === 'function' ? undefined : v))); }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  const ev = DEMO ? '年終有獎問答' : '年終尾牙有獎問答';
  if (u.pathname === '/play') return res.end(page('play.html', { token: u.searchParams.get('t') || '', eventName: ev, appVersion: 'v1.4' }));
  if (u.pathname === '/host') return res.end(page('host.html', { hostKey: u.searchParams.get('key') || '', eventName: ev, appVersion: 'v1.4' }));
  if (u.pathname === '/qr') return res.end(page('qr.html', {}));
  res.statusCode = 404; res.end('404');
}).listen(8765, () => console.log('listening http://localhost:8765' + (DEMO ? '（示範模式）' : '')));
