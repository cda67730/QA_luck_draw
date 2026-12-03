/**
 * 內部活動即時問答抽獎系統 — 伺服器端
 * 綁定在「問答抽獎系統」試算表上的 Apps Script 專案。
 *
 * Script Properties（專案設定 → 指令碼屬性）需由管理者自行設定：
 *   HOST_KEY    主持人頁金鑰
 *   WEBAPP_URL  Web App 網址（從「部署 → 管理部署作業」複製，結尾為 /exec）
 */

// ===== 常數 =====
var APP_VERSION = 'v1.4';   // 每次改版請同步更新，主持人頁右上角與「診斷」會顯示
var SH = {
  SETTINGS: '設定', QUESTIONS: '題目', PEOPLE: '名單', ANSWERS: '作答',
  DRAWS: '抽獎', RANKING: '排行', LOGS: '紀錄'
};
var HEADERS = {
  '設定': ['鍵', '值', '說明'],
  '題目': ['題序', '題目', '選項A', '選項B', '選項C', '選項D', '正確答案', '獎品名稱', '抽獎人數', '搶答前N名', '狀態', '開題時間', '對答案時間'],
  '名單': ['員編', '姓名', '部門', 'token', '個人連結', '進入時間'],
  '作答': ['時間戳', '題序', '員編', '姓名', '答案', '是否正確', '耗時ms', '作廢'],
  '抽獎': ['抽獎ID', '時間', '題序', '獎品名稱', '方式', '前N名', '設定人數', '實際抽出', '候選人數', '候選名單', '得獎員編', '得獎姓名', '作廢'],
  '排行': ['名次', '員編', '姓名', '答對題數', '答對總耗時ms'],
  '紀錄': ['時間', '操作者', '動作', '內容']
};
var CHOICES = ['A', 'B', 'C', 'D'];
var REVEAL_WAIT_MS = 1500;    // 對答案前等待途中答案
var CACHE_TTL = 21600;        // 6 小時（CacheService 上限）
var VOID = 'Y';

// ===== 試算表工具 =====
function ss_() { return SpreadsheetApp.getActiveSpreadsheet(); }

function sheet_(name) {
  var sh = ss_().getSheetByName(name);
  if (!sh) throw new Error('找不到工作表：' + name + '（請先執行「初始化工作表」）');
  return sh;
}

/** 讀整張表，回傳 { header, idx: {欄名: 索引}, rows: [[...]] }（不含標題列） */
function readTable_(name) {
  var values = sheet_(name).getDataRange().getValues();
  var header = values[0] || [];
  var idx = {};
  header.forEach(function (h, i) { idx[String(h).trim()] = i; });
  HEADERS[name].forEach(function (h) {
    if (!(h in idx)) throw new Error('工作表「' + name + '」缺少欄位：' + h);
  });
  return { header: header, idx: idx, rows: values.slice(1) };
}

function str_(v) { return v === null || v === undefined ? '' : String(v).trim(); }
function int_(v, dflt) {
  var n = parseInt(v, 10);
  return isNaN(n) ? dflt : n;
}

function settings_() {
  var t = readTable_(SH.SETTINGS), out = {};
  t.rows.forEach(function (r) { out[str_(r[t.idx['鍵']])] = r[t.idx['值']]; });
  return {
    eventName: str_(out['活動名稱']) || '有獎問答',
    defaultCount: int_(out['預設抽獎人數'], 1),
    defaultTopN: int_(out['預設前N名'], 10)
  };
}

function log_(actor, action, detail) {
  try {
    sheet_(SH.LOGS).appendRow([new Date(), actor, action, detail || '']);
  } catch (e) { /* 紀錄失敗不影響主流程 */ }
}

// ===== 題目 =====
function loadQuestions_() {
  var t = readTable_(SH.QUESTIONS), s = settings_(), list = [];
  t.rows.forEach(function (r, i) {
    var seq = int_(r[t.idx['題序']], NaN);
    if (isNaN(seq)) return;
    list.push({
      row: i + 2,
      seq: seq,
      text: str_(r[t.idx['題目']]),
      options: { A: str_(r[t.idx['選項A']]), B: str_(r[t.idx['選項B']]), C: str_(r[t.idx['選項C']]), D: str_(r[t.idx['選項D']]) },
      answer: str_(r[t.idx['正確答案']]).toUpperCase(),
      prize: str_(r[t.idx['獎品名稱']]),
      count: int_(r[t.idx['抽獎人數']], s.defaultCount),
      topN: int_(r[t.idx['搶答前N名']], s.defaultTopN),
      status: str_(r[t.idx['狀態']]) || '待出題'
    });
  });
  list.sort(function (a, b) { return a.seq - b.seq; });
  return list;
}

function findQuestion_(seq) {
  var qs = loadQuestions_();
  for (var i = 0; i < qs.length; i++) if (qs[i].seq === seq) return qs[i];
  throw new Error('找不到題序 ' + seq);
}

function setQuestionFields_(row, fields) {
  var t = readTable_(SH.QUESTIONS), sh = sheet_(SH.QUESTIONS);
  Object.keys(fields).forEach(function (k) {
    sh.getRange(row, t.idx[k] + 1).setValue(fields[k]);
  });
}

function validateQuestions_() {
  var errors = [], seen = {};
  loadQuestions_().forEach(function (q) {
    var p = '第 ' + q.row + ' 列（題序 ' + q.seq + '）：';
    if (seen[q.seq]) errors.push(p + '題序重複');
    seen[q.seq] = true;
    if (!q.text) errors.push(p + '題目空白');
    CHOICES.forEach(function (c) { if (!q.options[c]) errors.push(p + '選項' + c + ' 空白'); });
    if (CHOICES.indexOf(q.answer) < 0) errors.push(p + '正確答案需為 A/B/C/D');
    if (!q.prize) errors.push(p + '獎品名稱空白');
    if (q.count <= 0) errors.push(p + '抽獎人數需為正整數或空白');
    if (q.topN <= 0) errors.push(p + '搶答前N名需為正整數或空白');
  });
  return errors;
}

// ===== 名單 =====
function loadPeople_() {
  var t = readTable_(SH.PEOPLE), byToken = {}, byEmp = {};
  t.rows.forEach(function (r, i) {
    var p = { row: i + 2, emp: str_(r[t.idx['員編']]), name: str_(r[t.idx['姓名']]),
              token: str_(r[t.idx['token']]), entered: !!r[t.idx['進入時間']] };
    if (!p.emp) return;
    byEmp[p.emp] = p;
    if (p.token) byToken[p.token] = p;
  });
  return { byToken: byToken, byEmp: byEmp, idx: t.idx };
}

/** 以 token 找人（快取 token→{emp,name}） */
function personByToken_(token) {
  token = str_(token);
  if (!token) return null;
  var cache = CacheService.getScriptCache();
  var map = null, raw = cache.get('ptok');
  if (raw) map = JSON.parse(raw);
  if (!map) {
    map = {};
    var people = loadPeople_();
    Object.keys(people.byToken).forEach(function (k) {
      var p = people.byToken[k];
      map[k] = { emp: p.emp, name: p.name, row: p.row };
    });
    cache.put('ptok', JSON.stringify(map), CACHE_TTL);
  }
  return map[token] || null;
}

function newToken_() {
  return Utilities.getUuid().replace(/-/g, '');
}

/** 只用手動設定的網址：ScriptApp.getService().getUrl() 在新版部署下常回傳錯誤的部署 ID */
function webAppUrl_() {
  var url = str_(PropertiesService.getScriptProperties().getProperty('WEBAPP_URL'));
  // 去掉查詢字串，以及多帳號時瀏覽器加上的 /u/數字/（例如 /macros/u/3/s/... → /macros/s/...）
  return url.replace(/[?#].*$/, '').replace(/\/u\/\d+(?=\/)/g, '');
}

function playerLink_(token) {
  var base = webAppUrl_();
  return base ? base + '?page=play&t=' + token : '';
}

// ===== 活動狀態（快取 + Script Properties 持久化） =====
/**
 * state = {
 *   phase: 'idle' | 'open' | 'closing' | 'revealed' | 'drawn' | 'ended',
 *   seq, text, options, answer, openedAt, prize, count, topN（不倒數，一律由主持人按「對答案」截止）
 * }
 */
function getState_() {
  var cache = CacheService.getScriptCache();
  var raw = cache.get('state');
  if (!raw) {
    raw = PropertiesService.getScriptProperties().getProperty('STATE');
    if (raw) cache.put('state', raw, CACHE_TTL);
  }
  return raw ? JSON.parse(raw) : { phase: 'idle', seq: null };
}

function setState_(st) {
  var raw = JSON.stringify(st);
  PropertiesService.getScriptProperties().setProperty('STATE', raw);
  CacheService.getScriptCache().put('state', raw, CACHE_TTL);
}

function stateFromQuestion_(q, phase, openedAt) {
  return { phase: phase, seq: q.seq, text: q.text, options: q.options, answer: q.answer,
           openedAt: openedAt,
           prize: q.prize, count: q.count, topN: q.topN };
}

// ===== 作答 / 抽獎資料 =====
/** 某題有效作答（排除作廢、每人只取最早一筆），依時間戳排序 */
function answersFor_(seq) {
  var t = readTable_(SH.ANSWERS), first = {};
  t.rows.forEach(function (r, i) {
    if (int_(r[t.idx['題序']], NaN) !== seq) return;
    if (str_(r[t.idx['作廢']]) === VOID) return;
    var a = { row: i + 2, ts: Number(r[t.idx['時間戳']]), emp: str_(r[t.idx['員編']]),
              name: str_(r[t.idx['姓名']]), choice: str_(r[t.idx['答案']]),
              correct: r[t.idx['是否正確']] === true || str_(r[t.idx['是否正確']]).toUpperCase() === 'TRUE',
              elapsed: Number(r[t.idx['耗時ms']]) };
    if (!first[a.emp] || a.ts < first[a.emp].ts) first[a.emp] = a;
  });
  return Object.keys(first).map(function (k) { return first[k]; })
    .sort(function (a, b) { return a.ts - b.ts; });
}

/** 有效（未作廢）的得獎紀錄 */
function validDraws_() {
  var t = readTable_(SH.DRAWS), list = [];
  t.rows.forEach(function (r, i) {
    if (!str_(r[t.idx['抽獎ID']])) return;
    if (str_(r[t.idx['作廢']]) === VOID) return;
    list.push({ row: i + 2, id: str_(r[t.idx['抽獎ID']]), seq: int_(r[t.idx['題序']], null),
                prize: str_(r[t.idx['獎品名稱']]), emp: str_(r[t.idx['得獎員編']]),
                name: str_(r[t.idx['得獎姓名']]), requested: int_(r[t.idx['設定人數']], 0),
                drawn: int_(r[t.idx['實際抽出']], 0), pool: int_(r[t.idx['候選人數']], 0),
                mode: str_(r[t.idx['方式']]), topN: str_(r[t.idx['前N名']]) });
  });
  return list;
}

function winnerSet_() {
  var s = {};
  validDraws_().forEach(function (d) { if (d.emp) s[d.emp] = true; });
  return s;
}

/** 答對名單（排除已得獎者），依時間戳排序 */
function correctList_(seq) {
  var winners = winnerSet_(), excluded = 0, list = [];
  answersFor_(seq).forEach(function (a) {
    if (!a.correct) return;
    if (winners[a.emp]) { excluded++; return; }
    list.push(a);
  });
  return { list: list, excluded: excluded };
}

function markVoid_(sheetName, rows) {
  if (!rows.length) return;
  var t = readTable_(sheetName), sh = sheet_(sheetName), col = t.idx['作廢'] + 1;
  rows.forEach(function (r) { sh.getRange(r, col).setValue(VOID); });
}

// ===== Web App =====
function doGet(e) {
  var p = (e && e.parameter) || {};
  var title = settings_().eventName;
  var tpl;
  if (p.page === 'host') {
    if (!checkHostKey_(p.key)) return errorPage_('無權限');
    tpl = HtmlService.createTemplateFromFile('host');
    tpl.hostKey = p.key;
  } else if (p.page === 'play') {
    if (!personByToken_(p.t)) return errorPage_('連結無效，請洽工作人員');
    tpl = HtmlService.createTemplateFromFile('play');
    tpl.token = p.t;
  } else {
    return errorPage_('頁面不存在');
  }
  tpl.eventName = title;
  tpl.appVersion = APP_VERSION;
  return tpl.evaluate()
    .setTitle(title)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1');
}

function errorPage_(msg) {
  var t = HtmlService.createTemplate(
    '<div style="font-family:sans-serif;padding:40px;text-align:center;font-size:20px"><?= msg ?></div>');
  t.msg = msg;
  return t.evaluate().addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function include(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// ===== 回答者 API =====
function playerEnter(token) {
  var p = personByToken_(token);
  if (!p) return { ok: false, reason: 'invalid_token' };
  var cache = CacheService.getScriptCache();
  if (!cache.get('entered_' + p.emp)) {
    var people = loadPeople_(), me = people.byEmp[p.emp];
    if (me && !me.entered) {
      sheet_(SH.PEOPLE).getRange(me.row, people.idx['進入時間'] + 1).setValue(new Date());
    }
    cache.put('entered_' + p.emp, '1', CACHE_TTL);
  }
  return getPlayerState(token);
}

function getPlayerState(token) {
  var p = personByToken_(token);
  if (!p) return { ok: false, reason: 'invalid_token' };
  var st = getState_(), cache = CacheService.getScriptCache();
  var res = { ok: true, name: p.name, serverNow: Date.now(), phase: st.phase, current: null,
              myAnswer: { answered: false, choice: null, isCorrect: null },
              correctAnswer: null, prize: null };
  if (st.seq !== null && st.seq !== undefined && st.phase !== 'idle') {
    res.current = { seq: st.seq, text: st.text, options: st.options,
                    openedAt: st.openedAt,
                    accepting: st.phase === 'open' };
    var mine = cache.get('ans_' + st.seq + '_' + p.emp);
    if (mine) res.myAnswer = { answered: true, choice: mine, isCorrect: null };
    if (st.phase === 'revealed' || st.phase === 'drawn' || st.phase === 'ended') {
      res.correctAnswer = st.answer;
      if (mine) res.myAnswer.isCorrect = (mine === st.answer);
    }
  }
  var prize = cache.get('prize_' + p.emp);
  if (prize) res.prize = JSON.parse(prize);
  return res;
}

function submitAnswer(token, seq, choice) {
  var now = Date.now();   // 搶答時間：收到請求當下
  var p = personByToken_(token);
  if (!p) return { ok: false, reason: 'invalid_token' };
  seq = int_(seq, NaN);
  choice = str_(choice).toUpperCase();
  if (CHOICES.indexOf(choice) < 0) return { ok: false, reason: 'bad_choice' };
  var st = getState_();
  if (st.phase !== 'open' || st.seq !== seq) return { ok: false, reason: 'closed' };
  var cache = CacheService.getScriptCache(), key = 'ans_' + seq + '_' + p.emp;
  if (cache.get(key)) return { ok: false, reason: 'already', choice: cache.get(key) };
  cache.put(key, choice, CACHE_TTL);
  sheet_(SH.ANSWERS).appendRow([now, seq, p.emp, p.name, choice, choice === st.answer, now - st.openedAt, '']);
  return { ok: true, choice: choice };
}

// ===== 主持人 API =====
function checkHostKey_(key) {
  var real = PropertiesService.getScriptProperties().getProperty('HOST_KEY');
  return !!real && str_(key) === real;
}

function hostGuard_(key) {
  if (!checkHostKey_(key)) throw new Error('無權限');
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try { return fn(); } finally { lock.releaseLock(); }
}

function hostGetState(key) {
  hostGuard_(key);
  var st = getState_(), qs = loadQuestions_(), people = loadPeople_();
  var entered = 0, total = 0;
  Object.keys(people.byEmp).forEach(function (k) { total++; if (people.byEmp[k].entered) entered++; });
  var res = {
    eventName: settings_().eventName,
    serverNow: Date.now(),
    state: st,
    questions: qs.map(function (q) { return { seq: q.seq, status: q.status, prize: q.prize }; }),
    enteredCount: entered, totalPeople: total,
    current: null, nextSeq: null, prevSeq: null
  };
  var curIndex = -1;
  qs.forEach(function (q, i) { if (q.seq === st.seq) curIndex = i; });
  if (st.phase === 'idle') res.nextSeq = qs.length ? qs[0].seq : null;
  else if (curIndex >= 0 && curIndex + 1 < qs.length) res.nextSeq = qs[curIndex + 1].seq;

  if (st.seq !== null && st.seq !== undefined && st.phase !== 'idle') {
    var answers = answersFor_(st.seq);
    var cur = { seq: st.seq, text: st.text, options: st.options, prize: st.prize,
                count: st.count, topN: st.topN,
                openedAt: st.openedAt, answeredCount: answers.length,
                isLast: curIndex === qs.length - 1 };
    if (st.phase !== 'open' && st.phase !== 'closing') {
      var cl = correctList_(st.seq);
      cur.answer = st.answer;
      cur.correctTotal = answers.filter(function (a) { return a.correct; }).length;
      cur.excludedWinners = cl.excluded;
      cur.correctList = cl.list.map(function (a, i) {
        return { rank: i + 1, emp: a.emp, name: a.name, elapsed: a.elapsed };
      });
      var dist = { A: 0, B: 0, C: 0, D: 0 };
      answers.forEach(function (a) { if (dist[a.choice] !== undefined) dist[a.choice]++; });
      cur.distribution = dist;
    }
    if (st.phase === 'drawn') {
      var ds = validDraws_().filter(function (d) { return d.seq === st.seq; });
      cur.draw = ds.length ? {
        prize: ds[0].prize, requested: ds[0].requested, drawn: ds[0].drawn, pool: ds[0].pool,
        mode: ds[0].mode, topN: ds[0].topN,
        winners: ds.filter(function (d) { return d.emp; }).map(function (d) { return { emp: d.emp, name: d.name }; })
      } : null;
    }
    res.current = cur;
  }
  if (st.phase === 'ended') res.ranking = computeRanking_().slice(0, 10);
  return res;
}

function hostOpen(key, seq) {
  hostGuard_(key);
  return withLock_(function () {
    var st = getState_();
    if (st.phase === 'open' || st.phase === 'closing') throw new Error('目前題目還在作答中，請先對答案');
    var q = findQuestion_(int_(seq, NaN));
    var now = Date.now();
    setQuestionFields_(q.row, { '狀態': '作答中', '開題時間': now, '對答案時間': '' });
    setState_(stateFromQuestion_(q, 'open', now));
    log_('host', '出題', '第 ' + q.seq + ' 題');
    return hostGetState(key);
  });
}

function hostReveal(key) {
  hostGuard_(key);
  return withLock_(function () {
    var st = getState_();
    if (st.phase !== 'open') throw new Error('目前沒有作答中的題目');
    st.phase = 'closing';
    setState_(st);                       // 先停止收答案
    Utilities.sleep(REVEAL_WAIT_MS);     // 等途中的答案寫完
    var q = findQuestion_(st.seq);
    setQuestionFields_(q.row, { '狀態': '已對答案', '對答案時間': Date.now() });
    st.phase = 'revealed';
    setState_(st);
    log_('host', '對答案', '第 ' + st.seq + ' 題，正確答案 ' + st.answer);
    return hostGetState(key);
  });
}

/** mode: 'topN'（依搶答順序前 N 名）| 'allCorrect'（依全部答對者） */
function hostDraw(key, mode) {
  hostGuard_(key);
  return withLock_(function () {
    var st = getState_();
    if (st.phase !== 'revealed') throw new Error('請先對答案再抽獎');
    if (mode !== 'topN' && mode !== 'allCorrect') throw new Error('抽獎方式錯誤');
    var cl = correctList_(st.seq).list;
    var pool = mode === 'topN' ? cl.slice(0, st.topN) : cl.slice();
    var drawId = 'D' + Date.now();
    var modeLabel = mode === 'topN' ? '依搶答順序' : '依答對者';
    var winners = shuffle_(pool).slice(0, Math.min(st.count, pool.length));
    var base = [drawId, new Date(), st.seq, st.prize, modeLabel, mode === 'topN' ? st.topN : '',
                st.count, winners.length, pool.length, pool.map(function (a) { return a.emp; }).join(',')];
    var sh = sheet_(SH.DRAWS), cache = CacheService.getScriptCache();
    if (!winners.length) {
      sh.appendRow(base.concat(['', '', '']));
    } else {
      winners.forEach(function (w) {
        sh.appendRow(base.concat([w.emp, w.name, '']));
        cache.put('prize_' + w.emp, JSON.stringify({ seq: st.seq, prize: st.prize }), CACHE_TTL);
      });
    }
    st.phase = 'drawn';
    setState_(st);
    log_('host', '抽獎', '第 ' + st.seq + ' 題 ' + modeLabel + '，候選 ' + pool.length +
         ' 人，抽出 ' + winners.map(function (w) { return w.name; }).join('、'));
    return hostGetState(key);
  });
}

function shuffle_(arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(Math.random() * (i + 1));
    var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a;
}

/** 倒退一步並撤銷該步效果 */
function hostBack(key) {
  hostGuard_(key);
  return withLock_(function () {
    var st = getState_(), cache = CacheService.getScriptCache();
    if (st.phase === 'drawn') {
      // 得獎 → 對答案：抽獎作廢
      var ds = validDraws_().filter(function (d) { return d.seq === st.seq; });
      markVoid_(SH.DRAWS, ds.map(function (d) { return d.row; }));
      ds.forEach(function (d) { if (d.emp) cache.remove('prize_' + d.emp); });
      st.phase = 'revealed';
      setState_(st);
      log_('host', '倒退', '第 ' + st.seq + ' 題抽獎作廢');
    } else if (st.phase === 'revealed') {
      // 對答案 → 出題：重新收答案
      var q = findQuestion_(st.seq);
      setQuestionFields_(q.row, { '狀態': '作答中', '對答案時間': '' });
      st.phase = 'open';
      setState_(st);
      log_('host', '倒退', '第 ' + st.seq + ' 題重新開放作答');
    } else if (st.phase === 'open' || st.phase === 'ended') {
      if (st.phase === 'ended') {
        // 結束 → 最後一題的結果畫面
        var hasDraw = validDraws_().some(function (d) { return d.seq === st.seq; });
        st.phase = hasDraw ? 'drawn' : 'revealed';
        setState_(st);
        log_('host', '倒退', '取消結束活動');
        return hostGetState(key);
      }
      // 出題（第 n 題）→ 上一題：本題作答作廢
      var qs = loadQuestions_(), cur = findQuestion_(st.seq);
      var ans = answersAll_(st.seq);
      markVoid_(SH.ANSWERS, ans.map(function (a) { return a.row; }));
      var keys = ans.map(function (a) { return 'ans_' + st.seq + '_' + a.emp; });
      if (keys.length) cache.removeAll(keys);
      setQuestionFields_(cur.row, { '狀態': '待出題', '開題時間': '', '對答案時間': '' });
      var prev = null;
      qs.forEach(function (q) { if (q.seq < st.seq && q.status !== '待出題') prev = q; });
      log_('host', '倒退', '第 ' + st.seq + ' 題取消出題，作答 ' + ans.length + ' 筆作廢');
      if (!prev) {
        setState_({ phase: 'idle', seq: null });
      } else {
        var opened = readOpenedAt_(prev.row);
        var ns = stateFromQuestion_(prev, 'revealed', opened);
        if (validDraws_().some(function (d) { return d.seq === prev.seq; })) ns.phase = 'drawn';
        setState_(ns);
      }
    } else {
      throw new Error('目前無法倒退');
    }
    return hostGetState(key);
  });
}

/** 某題所有未作廢作答（含重複） */
function answersAll_(seq) {
  var t = readTable_(SH.ANSWERS), list = [];
  t.rows.forEach(function (r, i) {
    if (int_(r[t.idx['題序']], NaN) === seq && str_(r[t.idx['作廢']]) !== VOID) {
      list.push({ row: i + 2, emp: str_(r[t.idx['員編']]) });
    }
  });
  return list;
}

function readOpenedAt_(row) {
  var t = readTable_(SH.QUESTIONS);
  return Number(sheet_(SH.QUESTIONS).getRange(row, t.idx['開題時間'] + 1).getValue()) || null;
}

function hostEnd(key) {
  hostGuard_(key);
  return withLock_(function () {
    var st = getState_();
    if (st.phase !== 'revealed' && st.phase !== 'drawn') throw new Error('請先完成本題');
    writeRanking_();
    st.phase = 'ended';
    setState_(st);
    log_('host', '結束活動', '');
    return hostGetState(key);
  });
}

// ===== 排行 =====
function computeRanking_() {
  var people = loadPeople_(), stat = {};
  loadQuestions_().forEach(function (q) {
    answersFor_(q.seq).forEach(function (a) {
      if (!a.correct) return;
      var s = stat[a.emp] || (stat[a.emp] = { emp: a.emp, name: a.name, correct: 0, total: 0 });
      s.correct++;
      s.total += a.elapsed || 0;
    });
  });
  var list = Object.keys(stat).map(function (k) { return stat[k]; });
  list.sort(function (a, b) { return b.correct - a.correct || a.total - b.total; });
  list.forEach(function (s, i) {
    s.rank = i + 1;
    if (people.byEmp[s.emp]) s.name = people.byEmp[s.emp].name;
  });
  return list;
}

function writeRanking_() {
  var list = computeRanking_(), sh = sheet_(SH.RANKING);
  clearBody_(sh);
  if (list.length) {
    sh.getRange(2, 1, list.length, 5).setValues(list.map(function (s) {
      return [s.rank, s.emp, s.name, s.correct, s.total];
    }));
  }
  return list.length;
}

function clearBody_(sh) {
  var last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, Math.max(sh.getLastColumn(), 1)).clearContent();
}

// ===== 後台選單 =====
function onOpen() {
  SpreadsheetApp.getUi().createMenu('🎯 問答抽獎')
    .addItem('初始化工作表', 'menuInit')
    .addItem('產生 token 與連結', 'menuGenerateTokens')
    .addItem('重新產生選取列 token', 'menuRegenerateSelected')
    .addItem('開啟 QR Code 產生器', 'menuOpenQr')
    .addSeparator()
    .addItem('檢查題目格式', 'menuValidate')
    .addItem('顯示主持人頁網址', 'menuHostUrl')
    .addItem('更新整場排行', 'menuRanking')
    .addSeparator()
    .addItem('建立示範資料（第 1 題已有作答）', 'menuDemo')
    .addItem('診斷：顯示程式讀到的資料', 'menuDiagnose')
    .addItem('重置活動', 'menuReset')
    .addToUi();
}

function menuInit() {
  var ss = ss_(), created = [];
  Object.keys(HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, HEADERS[name].length).setValues([HEADERS[name]]).setFontWeight('bold');
      sh.setFrozenRows(1);
      created.push(name);
    }
  });
  var set = ss.getSheetByName(SH.SETTINGS);
  if (set.getLastRow() < 2) {
    set.getRange(2, 1, 3, 3).setValues([
      ['活動名稱', '有獎問答', '顯示於頁面標題'],
      ['預設抽獎人數', 1, '題目未填抽獎人數時使用'],
      ['預設前N名', 10, '題目未填搶答前N名時使用']
    ]);
  }
  ss.getSheetByName(SH.PEOPLE).getRange('A:A').setNumberFormat('@');
  ss.getSheetByName(SH.ANSWERS).getRange('C:C').setNumberFormat('@');
  var filled = fillSamples_();
  var msg = [];
  if (created.length) msg.push('已建立工作表：' + created.join('、'));
  if (filled.length) msg.push('已填入範例：' + filled.join('、'));
  alert_(msg.length ? msg.join('\n') + '\n\n下一步：「產生 token 與連結」' : '工作表與資料都已存在，未變更');
}

var SAMPLE_QUESTIONS = [
  { '題序': 1, '題目': '台灣最高的山是哪一座？', '選項A': '雪山', '選項B': '玉山', '選項C': '合歡山', '選項D': '阿里山', '正確答案': 'B', '獎品名稱': '咖啡券', '抽獎人數': 1, '搶答前N名': 5 },
  { '題序': 2, '題目': '一年中白天最長的節氣是？', '選項A': '春分', '選項B': '秋分', '選項C': '夏至', '選項D': '冬至', '正確答案': 'C', '獎品名稱': '電影票', '抽獎人數': 2, '搶答前N名': 10 },
  { '題序': 3, '題目': '下列哪一種水果不是熱帶水果？', '選項A': '芒果', '選項B': '鳳梨', '選項C': '蘋果', '選項D': '香蕉', '正確答案': 'C', '獎品名稱': '藍牙耳機', '抽獎人數': 1, '搶答前N名': 3 },
  { '題序': 4, '題目': '1 公里等於幾公尺？', '選項A': '10', '選項B': '100', '選項C': '1000', '選項D': '10000', '正確答案': 'C', '獎品名稱': '超商禮券 500 元', '抽獎人數': 3, '搶答前N名': 10 },
  { '題序': 5, '題目': '彩虹最外圈通常是什麼顏色？', '選項A': '紫色', '選項B': '紅色', '選項C': '藍色', '選項D': '綠色', '正確答案': 'B', '獎品名稱': '頭獎：平板電腦', '抽獎人數': 1, '搶答前N名': '' }
];
var SAMPLE_NAMES = ['王小明', '陳大華', '林美玲', '張志豪', '李佳穎', '黃建宏', '吳淑芬', '劉俊傑', '蔡宜君', '楊家豪',
  '許雅婷', '鄭宗翰', '謝佩珊', '郭冠宇', '洪詩涵', '曾柏翰', '周欣怡', '賴彥廷', '徐子晴', '葉承恩'];

/** 題目、名單沒有資料時填入範例（已有資料則不動） */
function fillSamples_() {
  var filled = [];
  var qsh = sheet_(SH.QUESTIONS);
  if (qsh.getLastRow() < 2) {
    var qt = readTable_(SH.QUESTIONS), width = qt.header.length;
    var qrows = SAMPLE_QUESTIONS.map(function (q) {
      var row = []; for (var c = 0; c < width; c++) row.push('');
      Object.keys(q).forEach(function (k) { row[qt.idx[k]] = q[k]; });
      row[qt.idx['狀態']] = '待出題';
      return row;
    });
    qsh.getRange(2, 1, qrows.length, width).setValues(qrows);
    filled.push('題目 ' + SAMPLE_QUESTIONS.length + ' 題');
  }
  var psh = sheet_(SH.PEOPLE);
  if (psh.getLastRow() < 2) {
    var rows = SAMPLE_NAMES.map(function (n, i) {
      return ['E' + ('00' + (i + 1)).slice(-3), n, '測試', '', '', ''];
    });
    psh.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
    filled.push('名單 ' + rows.length + ' 人');
  }
  return filled;
}

function generateTokens_(onlyRows) {
  var people = loadPeople_(), sh = sheet_(SH.PEOPLE), n = 0;
  var tCol = people.idx['token'] + 1, lCol = people.idx['個人連結'] + 1;
  Object.keys(people.byEmp).forEach(function (k) {
    var p = people.byEmp[k];
    var force = onlyRows && onlyRows.indexOf(p.row) >= 0;
    if (onlyRows && !force) return;
    if (p.token && !force) {
      sh.getRange(p.row, lCol).setValue(playerLink_(p.token));  // 補連結
      return;
    }
    var tok = newToken_();
    sh.getRange(p.row, tCol).setValue(tok);
    sh.getRange(p.row, lCol).setValue(playerLink_(tok));
    n++;
  });
  CacheService.getScriptCache().remove('ptok');
  return n;
}

function menuGenerateTokens() {
  var n = generateTokens_(null);
  var url = webAppUrl_();
  alert_('已產生 ' + n + ' 組新 token，並更新全部個人連結。' + (url ? '' : '\n\n⚠ 尚未設定指令碼屬性 WEBAPP_URL，個人連結欄為空白。請設定後再執行一次本功能。'));
}

function menuRegenerateSelected() {
  var sh = SpreadsheetApp.getActiveSheet();
  if (sh.getName() !== SH.PEOPLE) return alert_('請先到「名單」工作表選取要重新產生的列');
  var range = sh.getActiveRange(), rows = [];
  for (var r = range.getRow(); r < range.getRow() + range.getNumRows(); r++) if (r > 1) rows.push(r);
  if (!rows.length) return alert_('請選取名單資料列');
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('確定重新產生 ' + rows.length + ' 人的 token？舊連結與 QR 將立即失效。', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  alert_('已重新產生 ' + generateTokens_(rows) + ' 組 token');
}

function menuOpenQr() {
  var html = HtmlService.createTemplateFromFile('qr').evaluate().setWidth(900).setHeight(640);
  SpreadsheetApp.getUi().showModalDialog(html, 'QR Code 產生器');
}

/** 供 qr.html 呼叫 */
function getQrList() {
  var people = loadPeople_();
  return Object.keys(people.byEmp).map(function (k) {
    var p = people.byEmp[k];
    return { emp: p.emp, name: p.name, link: p.token ? playerLink_(p.token) : '' };
  }).sort(function (a, b) { return a.emp < b.emp ? -1 : 1; });
}

function menuValidate() {
  var errs = validateQuestions_();
  alert_(errs.length ? '發現 ' + errs.length + ' 個問題：\n\n' + errs.join('\n') : '題目格式正確 ✓');
}

function menuHostUrl() {
  var url = webAppUrl_();
  var hasKey = !!PropertiesService.getScriptProperties().getProperty('HOST_KEY');
  if (!url) return alert_('尚未設定指令碼屬性 WEBAPP_URL（從「部署 → 管理部署作業」複製 /exec 網址）。');
  alert_('主持人頁網址：\n' + url + '?page=host&key=（你設定的 HOST_KEY）' +
         (hasKey ? '' : '\n\n⚠ 尚未設定 Script Properties 的 HOST_KEY'));
}

function menuRanking() {
  alert_('已更新排行，共 ' + writeRanking_() + ' 人');
}

function menuReset() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('重置活動', '將清空作答、抽獎、排行、題目狀態與進入時間（保留題目與名單）。確定？', ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  resetEvent_();
  alert_('已重置');
}

function resetEvent_() {
  [SH.ANSWERS, SH.DRAWS, SH.RANKING].forEach(function (n) { clearBody_(sheet_(n)); });
  var qt = readTable_(SH.QUESTIONS), qsh = sheet_(SH.QUESTIONS), seqs = [];
  qt.rows.forEach(function (r, i) {
    if (!str_(r[qt.idx['題序']])) return;
    seqs.push(int_(r[qt.idx['題序']], 0));
    qsh.getRange(i + 2, qt.idx['狀態'] + 1).setValue('待出題');
    qsh.getRange(i + 2, qt.idx['開題時間'] + 1).setValue('');
    qsh.getRange(i + 2, qt.idx['對答案時間'] + 1).setValue('');
  });
  var people = loadPeople_(), psh = sheet_(SH.PEOPLE), keys = ['ptok', 'state'];
  Object.keys(people.byEmp).forEach(function (emp) {
    psh.getRange(people.byEmp[emp].row, people.idx['進入時間'] + 1).setValue('');
    keys.push('prize_' + emp, 'entered_' + emp);
    seqs.forEach(function (s) { keys.push('ans_' + s + '_' + emp); });
  });
  var cache = CacheService.getScriptCache();
  for (var i = 0; i < keys.length; i += 500) cache.removeAll(keys.slice(i, i + 500));
  PropertiesService.getScriptProperties().deleteProperty('STATE');
  log_('admin', '重置活動', '');
}

function diagnose_() {
  var ss = ss_(), lines = [];
  lines.push('程式版本：' + APP_VERSION + '（主持人頁右上角應顯示相同版本，否則請重新部署新版本）');
  lines.push('試算表名稱：' + ss.getName());
  lines.push('試算表 ID：' + ss.getId());
  Object.keys(HEADERS).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) { lines.push('「' + name + '」：找不到工作表'); return; }
    var v = sh.getDataRange().getValues();
    var head = (v[0] || []).map(str_);
    var missing = HEADERS[name].filter(function (h) { return head.indexOf(h) < 0; });
    lines.push('「' + name + '」：資料 ' + Math.max(v.length - 1, 0) + ' 列' +
               (missing.length ? '，缺少欄位：' + missing.join('、') : ''));
  });
  try { lines.push('可讀到的題目：' + loadQuestions_().length + ' 題'); } catch (e) { lines.push('讀題目錯誤：' + e.message); }
  try {
    var ppl = loadPeople_(), n = 0, t = 0;
    Object.keys(ppl.byEmp).forEach(function (k) { n++; if (ppl.byEmp[k].token) t++; });
    lines.push('名單：' + n + ' 人，已有 token ' + t + ' 人');
  } catch (e) { lines.push('讀名單錯誤：' + e.message); }
  var props = PropertiesService.getScriptProperties();
  lines.push('HOST_KEY：' + (props.getProperty('HOST_KEY') ? '已設定' : '未設定'));
  lines.push('WEBAPP_URL：' + (webAppUrl_() || '未設定'));
  return lines;
}

function menuDiagnose() {
  alert_(diagnose_().join('\n'));
}

// ===== 示範資料 =====
function menuDemo() {
  var ui = SpreadsheetApp.getUi();
  if (ui.alert('建立示範資料', '會先重置活動，再讓第 1 題進入作答中，並由名單第 4～18 位自動作答。確定？',
               ui.ButtonSet.OK_CANCEL) !== ui.Button.OK) return;
  var r = buildDemo_();
  alert_('已建立示範：第 ' + r.seq + ' 題作答中，已有 ' + r.count + ' 人作答（' + r.from + '～' + r.to + '）。\n\n' +
         r.keep + ' 保留給你用手機實際作答。\n打開主持人頁 → 重新整理 → 對答案 → 抽獎。');
}

function buildDemo_() {
  resetEvent_();
  var q = loadQuestions_()[0];
  if (!q) throw new Error('試算表「' + ss_().getName() + '」的題目工作表讀不到題目（題序欄需為數字）。請執行「診斷」查看。');
  var openedAt = Date.now() - 60000;
  setQuestionFields_(q.row, { '狀態': '作答中', '開題時間': openedAt, '對答案時間': '' });
  var st = stateFromQuestion_(q, 'open', openedAt);
  setState_(st);

  var people = loadPeople_();
  var list = Object.keys(people.byEmp).map(function (k) { return people.byEmp[k]; })
    .sort(function (a, b) { return a.row - b.row; });
  var keep = list.slice(0, 3), answerers = list.slice(3, 18);
  var wrong = CHOICES.filter(function (c) { return c !== q.answer; });
  var rows = [], cache = CacheService.getScriptCache(), psh = sheet_(SH.PEOPLE);
  var ts = openedAt + 2500;
  answerers.forEach(function (p, i) {
    ts += 800 + Math.floor(Math.random() * 1500);
    var choice = Math.random() < 0.7 ? q.answer : wrong[i % wrong.length];
    rows.push([ts, q.seq, p.emp, p.name, choice, choice === q.answer, ts - openedAt, '']);
    cache.put('ans_' + q.seq + '_' + p.emp, choice, CACHE_TTL);
    psh.getRange(p.row, people.idx['進入時間'] + 1).setValue(new Date(ts));
  });
  if (rows.length) sheet_(SH.ANSWERS).getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  log_('admin', '建立示範資料', '第 ' + q.seq + ' 題，' + rows.length + ' 筆作答');
  return {
    seq: q.seq, count: rows.length,
    from: answerers.length ? answerers[0].emp : '-', to: answerers.length ? answerers[answerers.length - 1].emp : '-',
    keep: keep.map(function (p) { return p.emp + ' ' + p.name; }).join('、') || '（無）'
  };
}

function alert_(msg) { SpreadsheetApp.getUi().alert(msg); }
