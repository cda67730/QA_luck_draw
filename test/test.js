const assert = require('assert');
const { makeEnv } = require('./mock');

const { freshSheets } = require('./fixtures');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('✓', name); }
  catch (e) { console.log('✗', name); console.log(e); process.exitCode = 1; }
}

function setup() {
  const g = makeEnv(freshSheets());
  g._props.HOST_KEY = 'k';
  g._props.WEBAPP_URL = 'https://script.google.com/macros/s/TEST/exec';
  g.generateTokens_(null);
  const ppl = g._sheets['名單']._data.slice(1).map(r => ({ emp: r[0], token: r[3], link: r[4] }));
  return { g, ppl };
}

test('token 產生：32 碼、唯一、連結正確', () => {
  const { ppl } = setup();
  const set = new Set(ppl.map(p => p.token));
  assert.equal(set.size, 20);
  ppl.forEach(p => {
    assert.match(p.token, /^[0-9a-f]{32}$/);
    assert.equal(p.link, 'https://script.google.com/macros/s/TEST/exec?page=play&t=' + p.token);
  });
});

test('題目格式檢查', () => {
  const { g } = setup();
  assert.deepEqual(Array.from(g.validateQuestions_()), []);
  g._sheets['題目']._data[1][6] = 'E';
  g._sheets['題目']._data[1][8] = '';
  assert.equal(g.validateQuestions_().length, 2);
});

test('進入：有效 / 無效 token、寫入進入時間、未出題為 idle', () => {
  const { g, ppl } = setup();
  assert.equal(g.playerEnter('xxx').ok, false);
  const r = g.playerEnter(ppl[0].token);
  assert.equal(r.ok, true);
  assert.equal(r.name, '人1');
  assert.equal(r.current, null);
  assert.ok(g._sheets['名單']._data[1][5]);
  assert.equal(g.hostGetState('k').enteredCount, 1);
});

test('主持人金鑰錯誤被拒', () => {
  const { g } = setup();
  assert.throws(() => g.hostGetState('wrong'), /無權限/);
  delete g._props.HOST_KEY;
  assert.throws(() => g.hostGetState(''), /無權限/);
});

test('完整流程：出題、作答、拒收、對答案、答對名單排序', () => {
  const { g, ppl } = setup();
  let h = g.hostOpen('k', 1);
  assert.equal(h.state.phase, 'open');
  assert.equal(h.current.answer, undefined, '作答中不可回傳答案給主持人畫面');
  const st = g.getPlayerState(ppl[0].token);
  assert.equal(st.current.seq, 1);
  assert.equal(st.correctAnswer, null);
  assert.ok(!JSON.stringify(st).includes('"answer"'), '回答者狀態不得含答案');

  // 依序作答：E003 答對最快、E001 答錯、E002 答對、E004 答對
  g._tick(1000); assert.equal(g.submitAnswer(ppl[2].token, 1, 'B').ok, true);
  g._tick(500);  assert.equal(g.submitAnswer(ppl[0].token, 1, 'A').ok, true);
  g._tick(500);  assert.equal(g.submitAnswer(ppl[1].token, 1, 'b').ok, true);
  g._tick(500);  assert.equal(g.submitAnswer(ppl[3].token, 1, 'B').ok, true);
  // 重複作答
  assert.equal(g.submitAnswer(ppl[0].token, 1, 'B').reason, 'already');
  // 非目前題序
  assert.equal(g.submitAnswer(ppl[5].token, 2, 'B').reason, 'closed');
  // 非法選項
  assert.equal(g.submitAnswer(ppl[5].token, 1, 'E').reason, 'bad_choice');

  const me = g.getPlayerState(ppl[0].token);
  assert.equal(me.myAnswer.answered, true);
  assert.equal(me.myAnswer.choice, 'A');
  assert.equal(me.myAnswer.isCorrect, null);

  h = g.hostReveal('k');
  assert.equal(h.state.phase, 'revealed');
  assert.equal(h.current.answer, 'B');
  assert.deepEqual(Array.from(h.current.correctList, x => x.emp), ['E003', 'E002', 'E004']);
  assert.equal(h.current.answeredCount, 4);
  assert.equal(h.current.distribution.A, 1);
  assert.equal(h.current.distribution.B, 3);
  // 對答案後拒收
  assert.equal(g.submitAnswer(ppl[6].token, 1, 'B').reason, 'closed');
  const me2 = g.getPlayerState(ppl[0].token);
  assert.equal(me2.correctAnswer, 'B');
  assert.equal(me2.myAnswer.isCorrect, false);
  assert.equal(g.getPlayerState(ppl[2].token).myAnswer.isCorrect, true);
});

test('不倒數：開題很久後仍可作答，直到主持人對答案', () => {
  const { g, ppl } = setup();
  g.hostOpen('k', 2);            // 試算表有填秒數 20，也不應生效
  g._tick(600000); assert.equal(g.submitAnswer(ppl[0].token, 2, 'C').ok, true);
  assert.equal(g.getPlayerState(ppl[1].token).current.timeLimitSec, undefined);
  g.hostReveal('k');
  assert.equal(g.submitAnswer(ppl[1].token, 2, 'C').reason, 'closed');
});

test('作答中不能出下一題、未對答案不能抽獎', () => {
  const { g } = setup();
  g.hostOpen('k', 1);
  assert.throws(() => g.hostOpen('k', 2), /作答中/);
  assert.throws(() => g.hostDraw('k', 'topN'), /先對答案/);
});

test('抽獎：前 N 名範圍、不足額全抽、已得獎者排除但可作答、中獎通知', () => {
  const { g, ppl } = setup();
  // 第 1 題：前 5 名抽 1 人；6 人答對
  g.hostOpen('k', 1);
  for (let i = 0; i < 6; i++) { g._tick(100); g.submitAnswer(ppl[i].token, 1, 'B'); }
  g.hostReveal('k');
  let h = g.hostDraw('k', 'topN');
  assert.equal(h.state.phase, 'drawn');
  assert.equal(h.current.draw.winners.length, 1);
  assert.equal(h.current.draw.pool, 5);
  const w1 = h.current.draw.winners[0].emp;
  assert.ok(['E001', 'E002', 'E003', 'E004', 'E005'].includes(w1));
  assert.ok(!h.current.correctList.some(x => x.emp === w1), '得獎者不在答對名單');
  const wTok = ppl.find(p => p.emp === w1).token;
  assert.equal(g.getPlayerState(wTok).prize.prize, '咖啡券');
  // 抽過不能再抽
  assert.throws(() => g.hostDraw('k', 'allCorrect'), /先對答案/);

  // 第 2 題：設定抽 2 人，只有 得獎者 + 1 人答對 → 只能抽 1 人
  g.hostOpen('k', 2);
  g._tick(100); assert.equal(g.submitAnswer(wTok, 2, 'C').ok, true, '得獎者仍可作答');
  const other = ppl.find(p => p.emp !== w1);
  g._tick(100); g.submitAnswer(other.token, 2, 'C');
  g.hostReveal('k');
  h = g.hostGetState('k');
  assert.deepEqual(Array.from(h.current.correctList, x => x.emp), [other.emp]);
  assert.equal(h.current.excludedWinners, 1);
  h = g.hostDraw('k', 'allCorrect');
  assert.equal(h.current.draw.requested, 2);
  assert.equal(h.current.draw.drawn, 1);
  assert.equal(h.current.draw.winners[0].emp, other.emp);

  // 第 3 題：沒人答對 → 無人可抽
  g.hostOpen('k', 3);
  g.submitAnswer(ppl[10].token, 3, 'A');
  g.hostReveal('k');
  h = g.hostDraw('k', 'allCorrect');
  assert.equal(h.current.draw.drawn, 0);
  assert.equal(h.current.draw.winners.length, 0);
});

test('倒退：得獎→對答案（抽獎作廢、恢復資格）', () => {
  const { g, ppl } = setup();
  g.hostOpen('k', 1);
  g.submitAnswer(ppl[0].token, 1, 'B');
  g.hostReveal('k');
  g.hostDraw('k', 'allCorrect');
  assert.ok(g.getPlayerState(ppl[0].token).prize);
  const h = g.hostBack('k');
  assert.equal(h.state.phase, 'revealed');
  assert.equal(g.getPlayerState(ppl[0].token).prize, null);
  assert.deepEqual(Array.from(h.current.correctList, x => x.emp), ['E001']);
  assert.equal(g._sheets['抽獎']._data[1][12], 'Y');
  // 可再抽
  assert.equal(g.hostDraw('k', 'allCorrect').current.draw.winners[0].emp, 'E001');
});

test('倒退：對答案→出題（重新收答、不倒數、已答保留）', () => {
  const { g, ppl } = setup();
  g.hostOpen('k', 1); g.hostReveal('k');
  g.hostOpen('k', 2);
  g.submitAnswer(ppl[0].token, 2, 'C');
  g.hostReveal('k');
  const h = g.hostBack('k');
  assert.equal(h.state.phase, 'open');
  g._tick(60000);
  assert.equal(g.submitAnswer(ppl[1].token, 2, 'C').ok, true, '重開後可作答');
  assert.equal(g.submitAnswer(ppl[0].token, 2, 'C').reason, 'already');
});

test('倒退：出題（第 n 題）→ 上一題（作答作廢、可重新作答、回到上一題狀態）', () => {
  const { g, ppl } = setup();
  g.hostOpen('k', 1);
  g.submitAnswer(ppl[0].token, 1, 'B');
  g.hostReveal('k');
  g.hostDraw('k', 'allCorrect');
  g.hostOpen('k', 2);
  g.submitAnswer(ppl[1].token, 2, 'C');
  let h = g.hostBack('k');
  assert.equal(h.state.phase, 'drawn');
  assert.equal(h.state.seq, 1);
  assert.equal(g._sheets['作答']._data[2][7], 'Y');
  assert.equal(g._sheets['題目']._data[2][11], '待出題');
  const ps = g.getPlayerState(ppl[1].token);
  assert.equal(ps.current.seq, 1);
  // 重新出第 2 題，剛才作答者可重答
  g.hostOpen('k', 2);
  assert.equal(g.getPlayerState(ppl[1].token).myAnswer.answered, false);
  assert.equal(g.submitAnswer(ppl[1].token, 2, 'A').ok, true);
  g.hostReveal('k');
  h = g.hostGetState('k');
  assert.equal(h.current.answeredCount, 1);
  assert.equal(h.current.correctList.length, 0, '作廢的答對紀錄不列入');

  // 第 1 題出題中倒退 → idle
  const { g: g2, ppl: p2 } = setup();
  g2.hostOpen('k', 1);
  g2.submitAnswer(p2[0].token, 1, 'B');
  h = g2.hostBack('k');
  assert.equal(h.state.phase, 'idle');
  assert.equal(g2.getPlayerState(p2[0].token).current, null);
});

test('結束活動、排行、倒退取消結束', () => {
  const { g, ppl } = setup();
  g.hostOpen('k', 1);
  g._tick(100); g.submitAnswer(ppl[0].token, 1, 'B');
  g._tick(100); g.submitAnswer(ppl[1].token, 1, 'B');
  g.hostReveal('k');
  g.hostOpen('k', 2);
  g._tick(300); g.submitAnswer(ppl[1].token, 2, 'C');
  g.hostReveal('k');
  let h = g.hostEnd('k');
  assert.equal(h.state.phase, 'ended');
  assert.equal(h.ranking[0].emp, 'E002');
  assert.equal(h.ranking[0].correct, 2);
  assert.equal(g._sheets['排行']._data[1][1], 'E002');
  h = g.hostBack('k');
  assert.equal(h.state.phase, 'revealed');
});

test('快取遺失：狀態與名單可從試算表 / 屬性回補', () => {
  const { g, ppl } = setup();
  g.hostOpen('k', 1);
  Object.keys(g._cache).forEach(k => delete g._cache[k]);
  const st = g.getPlayerState(ppl[0].token);
  assert.equal(st.ok, true);
  assert.equal(st.current.seq, 1);
  assert.equal(g.submitAnswer(ppl[0].token, 1, 'B').ok, true);
});

test('重新產生 token：舊連結失效', () => {
  const { g, ppl } = setup();
  g.generateTokens_([2]);
  assert.equal(g.getPlayerState(ppl[0].token).ok, false);
  const newTok = g._sheets['名單']._data[1][3];
  assert.notEqual(newTok, ppl[0].token);
  assert.equal(g.getPlayerState(newTok).ok, true);
  assert.equal(g.getPlayerState(ppl[1].token).ok, true);
});

test('重置活動', () => {
  const { g, ppl } = setup();
  g.playerEnter(ppl[0].token);
  g.hostOpen('k', 1); g.submitAnswer(ppl[0].token, 1, 'B'); g.hostReveal('k'); g.hostDraw('k', 'allCorrect');
  g.resetEvent_();
  assert.equal(g._sheets['作答']._data.slice(1).filter(r => r.some(v => v !== '')).length, 0);
  assert.equal(g._sheets['題目']._data[1][11], '待出題');
  assert.equal(g._sheets['名單']._data[1][5], '');
  assert.equal(g.getPlayerState(ppl[0].token).current, null);
  assert.equal(g.getPlayerState(ppl[0].token).prize, null);
  g.hostOpen('k', 1);
  assert.equal(g.getPlayerState(ppl[0].token).myAnswer.answered, false);
});

console.log(`\n${passed} passed`);
