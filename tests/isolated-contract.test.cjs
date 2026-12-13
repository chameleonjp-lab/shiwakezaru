'use strict';
// Full game is only syntax-compiled, never evaluated. Selected closures run with local fakes.
// Builtins only; no timers, sockets, subprocesses, browser, installs, real audio or real storage.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'common-ui.js'), 'utf8');
const validator = fs.readFileSync(path.join(root, 'normal-score-ack8.js'), 'utf8');
const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
assert.equal(inline.length, 1);
new vm.Script(inline[0], { filename: 'index-inline-syntax-only.js' });
const saved = new Map();
const windowFake = { localStorage: { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) } };
const uiContext = vm.createContext({ window: windowFake, navigator: { languages: ['ja'] } });
new vm.Script(ui, { filename: 'common-ui.js' }).runInContext(uiContext, { timeout: 1000 });
const C = windowFake.ShiwakeCommon;
assert.equal(C.languages.length, 15);
const keys = Object.keys(C.catalogs.en).sort();
for (const [id] of C.languages) {
  assert.deepEqual(Object.keys(C.catalogs[id]).sort(), keys, id + ' key coverage');
  C.setLanguage(id);
  for (const key of keys) {
    assert.equal(typeof C.catalogs[id][key], 'string');
    assert.ok(C.catalogs[id][key].length > 0);
    assert.ok(!C.t(key, { n: 99, name: '<img>', type: '🐵' }).includes('{'), id + '/' + key);
  }
  assert.equal(C.catalogs[id].rulesText.split('\n').length, 6);
}
assert.equal(C.chooseLanguage('ja', ['fr']), 'ja');
assert.equal(C.chooseLanguage(null, ['xx', 'zh-TW']), 'zh-Hant');
assert.equal(C.chooseLanguage(null, ['pt-PT']), 'pt-BR');
assert.equal(C.chooseLanguage(null, ['unknown']), 'en');
assert.equal(C.parseAudio(null).enabled, true);
assert.ok(C.parseAudio(null).volume > 0);
assert.equal(C.parseAudio('{"enabled":false,"volume":0}').enabled, false);
assert.equal(C.parseAudio('{"enabled":false,"volume":0}').volume, 0);
assert.equal(C.parseAudio('null').volume, 0.35);

function selected(name) {
  const regex = new RegExp('^      (?:async )?function ' + name + '\\(', 'm');
  const match = regex.exec(inline[0]);
  assert.ok(match, 'Known closure: ' + name);
  const rest = inline[0].slice(match.index);
  const end = rest.slice(1).search(/^      (?:async )?function /m);
  assert.ok(end >= 0, 'Closure boundary: ' + name);
  return rest.slice(0, end + 1);
}
const names = ['normalizePlayerName', 'getStoredPlayerName', 'getCurrentPlayerName', 'requestGameStart', 'persistHomeName', 'submitScore', 'readSubmitScoreResponse', 'loadResultRanking', 'readRankingResponse', 'getRankingRank', 'openXShare', 'dismissShareFallback'];
const selectedSource = names.map(selected).join('\n');
let countdowns = 0;
let calls = [];
let resolveSubmit;
let resolveFirstRanking;
let resolveSecondRanking;
const classFake = { add() {}, remove() {} };
const nodes = new Map();
const node = id => { if (!nodes.has(id)) nodes.set(id, { value: '', textContent: '', classList: classFake, focus() {} }); return nodes.get(id); };
const sandbox = {
  Object, Number, String, Boolean, JSON, Promise, encodeURIComponent,
  currentPlay: null, finalResult: null, submission: null, playSerial: 0, shareGeneration: 0, nameSaveFailed: false,
  state: { status: 'home' }, rankingRequestId: 0, rankingRows: [], rankingStatusKey: '',
  GAME_PLAYER_NAME_KEY: 'own', PLAYER_NAME_KEY: 'legacy', GAME_SLUG: 'shiwakezaru', CLIENT_VERSION: 'test-only',
  SUPABASE_URL: 'https://invalid.example', SUPABASE_PUBLISHABLE_KEY: 'fake-only',
  el: { homeNameInput: { value: '' }, resultRankingPanel: {}, refreshRankingButton: {}, rankingStatus: {} },
  C: { unlockAudio() {}, sound() {} },
  t: key => key, updatePlayerNameViews() {}, updateRankControls() {}, showToast() {},
  safeGetItem: key => saved.get(key) ?? null, safeSetItem: (key, value) => { saved.set(key, value); return true; },
  startCountdown: () => { countdowns++; sandbox.state.status = 'countdown'; },
  isSupabaseConfigured: () => true,
  document: { getElementById: node },
  window: { open: () => null },
  fetch: (...args) => { calls.push(args); return new Promise(resolve => { resolveSubmit = resolve; }); },
  renderRankingStatus: key => { sandbox.rankingStatusKey = key; },
  renderRankingList: rows => { sandbox.renderedRows = rows; },
};
const ctx = vm.createContext(sandbox);
new vm.Script(validator + '\n' + selectedSource, { filename: 'selected-reviewed-closures.js' }).runInContext(ctx, { timeout: 1000 });
const response = (payload, ok = true) => ({ ok, status: ok ? 200 : 400, text: async () => JSON.stringify(payload) });

async function main() {
  saved.set('legacy', 'old name');
  assert.equal(sandbox.getStoredPlayerName(), 'old name');
  saved.set('own', '');
  assert.equal(sandbox.getStoredPlayerName(), '', 'Cleared own name does not resurrect shared name');
  sandbox.el.homeNameInput.value = '   ';
  sandbox.requestGameStart();
  assert.equal(sandbox.currentPlay.eligible, false);
  assert.ok(Object.isFrozen(sandbox.currentPlay));
  sandbox.requestGameStart();
  assert.equal(countdowns, 1, 'Double start is ignored');
  sandbox.state.status = 'result';
  sandbox.finalResult = Object.freeze({ play: sandbox.currentPlay, retired: false, finalScore: 100 });
  await sandbox.submitScore();
  assert.equal(calls.length, 0, 'Anonymous result never sent');
  sandbox.state.status = 'home';
  sandbox.el.homeNameInput.value = ' Alice ';
  sandbox.requestGameStart();
  const play = sandbox.currentPlay;
  sandbox.finalResult = Object.freeze({ play, retired: false, finalScore: -15 });
  sandbox.state.status = 'result';
  const sending = sandbox.submitScore();
  sandbox.el.homeNameInput.value = 'Bob';
  await sandbox.submitScore();
  assert.equal(calls.length, 1, 'Concurrent submissions guarded');
  const body = JSON.parse(calls[0][1].body);
  assert.equal(body.p_display_name, 'Alice');
  assert.equal(body.p_score, -15);
  assert.deepEqual(Object.keys(body).sort(), ['p_client_version', 'p_display_name', 'p_game_slug', 'p_score']);
  sandbox.state.status = 'home';
  sandbox.requestGameStart();
  const nextAttempt = sandbox.submission;
  resolveSubmit(response([{ accepted: true, result_normalized_name: 'Alice', result_display_name: 'Alice', result_first_score: -15, result_best_score: -15, result_play_count: 1, is_first_play: true, is_new_best: true }]));
  await sending;
  assert.equal(sandbox.submission, nextAttempt);
  assert.equal(nextAttempt.status, 'idle', 'Old completion cannot mark new play sent');
  sandbox.finalResult = Object.freeze({ play: sandbox.currentPlay, retired: true, finalScore: 20 });
  await sandbox.submitScore();
  assert.equal(calls.length, 1, 'Retire never sent');
  sandbox.finalResult = Object.freeze({ play: sandbox.currentPlay, retired: false, finalScore: 20 });
  sandbox.fetch = () => Promise.reject(new Error('fake network failure'));
  await sandbox.submitScore();
  assert.equal(sandbox.submission.status, 'uncertain');
  await sandbox.submitScore();
  assert.equal(sandbox.submission.status, 'uncertain', 'No ambiguous retry');
  assert.equal(sandbox.getRankingRank({ score: 20 }, 0), null, 'No invented tie rank');
  assert.equal(sandbox.getRankingRank({ rank_no: 2 }, 9), 2);
  await assert.rejects(sandbox.readRankingResponse(response({ unexpected: true })));
  await assert.rejects(sandbox.readSubmitScoreResponse({ ok: true, text: async () => '{bad' }));
  sandbox.fetch = () => new Promise(resolve => { if (!resolveFirstRanking) resolveFirstRanking = resolve; else resolveSecondRanking = resolve; });
  const older = sandbox.loadResultRanking();
  const newer = sandbox.loadResultRanking({ force: true });
  resolveSecondRanking(response([{ display_name: 'new', score: 99 }]));
  await newer;
  resolveFirstRanking(response([{ display_name: 'old', score: 1 }]));
  await older;
  assert.equal(sandbox.renderedRows[0].display_name, 'new', 'Stale response rejected');
  sandbox.openXShare('日本語 & #仕分けざる\nhttps://example.invalid/');
  assert.ok(node('shareFallbackText').value.includes('日本語 &'));
  let target;
  sandbox.window.open = () => ({ opener: 'old', location: { replace: url => { target = url; } }, document: { createElement: () => ({}), head: { appendChild() {} } } });
  sandbox.openXShare('test & #仕分けざる\nline');
  assert.equal(new URL(target).searchParams.get('text'), 'test & #仕分けざる\nline');
  console.log('PASS: isolated locale/storage/name/submission/ranking/X closures; no game IIFE or network executed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });

// Drive the actual countdown and frame callbacks. Geometry and hit testing are simulated.
for (const width of [320, 402]) {
  let now = 0, seq = 0, frames = 0;
  const callbacks = new Map(), events = {}, starts = [], noop = () => {};
  const listen = (k, fn) => { events[k] = fn; };
  const schedule = (fn, delay, repeat=false) => { callbacks.set(++seq, { fn, delay, repeat }); return seq; };
  const cancel = key => callbacks.delete(key);
  const nodes = [];
  const side = width === 320 ? 44 : 50;
  let covered = true, raf, uuid = 0;
  const field = {left:0,top:80,right:width,bottom:480,width,height:400};
  const d = {hidden:false,addEventListener:listen,
    createElement:()=>({dataset:{},style:{},classList:{add:noop,remove:noop},setAttribute:noop,
      addEventListener(k,fn){if(k==='pointerdown'){this.bound=k;this.press=fn}},removeEventListener:noop,
      getBoundingClientRect(){
        const x=parseFloat(this.style.left), y=field.top+parseFloat(this.style.top);
        return {left:x-side/2,right:x+side/2,top:y-side/2,bottom:y+side/2};
      }}),
    elementFromPoint(x,y){
      if(covered||y<field.top||y>=field.bottom)return null;
      return nodes.find(n=>{
        const b=n.getBoundingClientRect();
        return n.bound==='pointerdown'&&x>=b.left&&x<b.right&&y>=b.top&&y<b.bottom;
      });
    }
  };
  const x = {
    document:d, window:{addEventListener:listen, setTimeout:schedule, clearTimeout:cancel, setInterval:(fn,delay)=>schedule(fn,delay,true), clearInterval:cancel,
      innerWidth:width,innerHeight:600,
      requestAnimationFrame:fn=>{raf=fn;return ++frames}, cancelAnimationFrame:()=>{raf=null}, crypto:{randomUUID:()=>String(++uuid)}},
    C:{sound:noop,unlockAudio:noop,silence:noop}, t:k=>k, performance:{now:()=>now}, Date:{now:()=>now},
    el:{homeNameInput:{value:'Sort'},countdownNumber:{},gameField:{
      getBoundingClientRect:()=>field,appendChild:n=>nodes.push(n)}},
    screens:Object.fromEntries(['home','game','countdown'].map(k=>[k,{classList:{add:()=>{x.screen=k},remove:noop}}])),
    playStartHandoff:{record:(id,time)=>starts.push([id,time,x.screen])},
    persistHomeName:noop,updatePlayerNameViews:noop,updateBestScoreText:noop,dismissShareFallback:noop,
    makeZoneAssignments:()=>({}),applyZoneAssignments:noop,makeSequence:()=>Array(99).fill('🐵'),shuffle:a=>a,
    processItem:()=>assert.fail('a target reached miss processing before first input'),
    clearGameFieldItems:()=>{nodes.length=0},updateGameHud:noop,maybeSpeedUp:noop
  };
  const take=(a,b)=>inline[0].slice(inline[0].indexOf(a),inline[0].indexOf(b,inline[0].indexOf(a)));
  vm.runInNewContext([
    take('let state = createInitialState()', 'function createInitialState()'),
    take('const TOTAL_ITEMS =', 'const BEST_KEY ='),
    take('function gameLoop(', 'function maybeSpeedUp('),
    take('function getFieldMetrics(', 'function onPointerMove('),
    selected('cleanupDragListeners'), 'function onPointerMove(){} function onPointerUp(){} function onPointerCancel(){}',
    'globalThis.gameClock=()=>state.startedAt;',
    ...['createInitialState','showScreen','requestGameStart','normalizePlayerName','startCountdown','startGame','stopGameLoop','finishToHome'].map(selected),
    take('document.addEventListener("visibilitychange"', 'el.closeRulesButton.addEventListener')
  ].join('\n'),x);
  const hide=h=>{ d.hidden=h; events.visibilitychange(); };
  function step(ms, mark) {
    assert.equal(callbacks.size,1);
    const [key,item]=[...callbacks][0];
    assert.equal(item.delay,ms);
    now+=ms; if(!item.repeat) callbacks.delete(key); item.fn();
    assert.equal(x.el.countdownNumber.textContent,mark);
  }
  x.requestGameStart();x.requestGameStart();
  step(700,'2');now+=250;
  const old=[...callbacks.values()][0];
  hide(true);now+=30000;old.fn();
  assert.equal(x.el.countdownNumber.textContent,'2','hidden callback advanced a mark');
  assert.equal(callbacks.size,0);assert.equal(frames,0);
  hide(false);hide(false);old.fn();
  step(450,'1');step(700,'go');
  const go=[...callbacks.values()][0];
  now+=100;events.pagehide();hide(true);now+=1000;
  hide(false);go.fn();assert.equal(callbacks.size,0);
  events.pageshow();events.pageshow();hide(false);go.fn();
  assert.deepEqual(starts,[]);assert.equal(x.screen,'countdown');
  step(600,'go');go.fn();hide(false);
  assert.deepEqual(starts,[],'booking a frame is not a start');assert.equal(frames,1);
  const stalled=raf;
  x.finishToHome();stalled(now);assert.equal(raf,null);assert.deepEqual(starts,[]);
  x.requestGameStart();step(700,'2');step(700,'1');step(700,'go');step(700,'go');
  const tick=ms=>{now+=ms;raf(now)};
  const clock=x.gameClock();
  assert.equal(clock,now);assert.equal(nodes.length,0);
  covered=false;
  hide(true);
  for(let n=0;n<600;n++)tick(50);
  assert.equal(nodes.length,0,'background RAF must not spawn a single target');
  assert.deepEqual(starts,[]);
  hide(false);tick(50);
  assert.equal(nodes.length,3);
  assert.equal(parseFloat(nodes[0].style.top),-36,'no catch-up after a hidden interval');
  const owner=raf;
  stalled(now+50);
  assert.equal(raf,owner,'a prior run cannot schedule another frame');
  assert.equal(parseFloat(nodes[0].style.top),-36);
  tick(50);
  assert.ok(nodes.every(n=>n.getBoundingClientRect().bottom<field.top));
  assert.deepEqual(starts,[],'all three targets still clipped');
  tick(50);tick(50);assert.deepEqual(starts,[],'10.8px is not enough at either size');
  const positions=()=>nodes.map(n=>n.style.top);
  const frozen=positions();
  events.pagehide();
  for(let n=0;n<600;n++)tick(50);
  assert.deepEqual(positions(),frozen,'pagehide alone freezes the approach');
  hide(true);events.pageshow();tick(50);
  assert.deepEqual(positions(),frozen,'pageshow is not visibility');
  hide(false);now+=30000;tick(16);assert.deepEqual(positions(),frozen);
  covered=true;tick(50);
  assert.ok(nodes.every(n=>n.getBoundingClientRect().bottom>field.top));
  assert.deepEqual(starts,[],'covered targets cannot receive a tap');
  const press=(beforeStart=false)=>{
    const b=nodes[0].getBoundingClientRect();
    const clientX=(b.left+b.right)/2, clientY=(Math.max(field.top,b.top)+b.bottom)/2;
    assert.equal(d.elementFromPoint(clientX,clientY),nodes[0]);
    if(!beforeStart) assert.ok(clientY>=x.window.visualViewport.offsetTop);
    nodes[0].press({pointerId:1,clientX,clientY,preventDefault:noop,stopPropagation:noop});
  };
  covered=false;tick(16);
  assert.deepEqual(starts,[],'a sliver of the frame is not a readable instruction');
  press(true);assert.equal(vm.runInNewContext('dragItem',x),null);
  covered=true;
  for(let i=0;i<2500;i++)tick(50);
  assert.equal(nodes.length,3,'only the first wave waits under the cover');
  assert.deepEqual(starts,[]);
  covered=false;
  x.window.visualViewport={offsetTop:0,offsetLeft:0,width:60,height:440};
  for(let i=0;i<160;i++)tick(50);
  assert.deepEqual(starts,[],'zoomed beyond every lane');
  x.window.visualViewport={offsetTop:300,offsetLeft:0,width,height:250};
  let reachedY;
  for(let i=0;i<160&&!starts.length;i++){
    tick(50);
    if(starts.length) reachedY=field.top+parseFloat(nodes[0].style.top);
  }
  assert.ok(reachedY>=300&&reachedY<field.bottom,'outside the visible viewport is not playable');
  assert.deepEqual(starts,[['2',now,'game']]);
  tick(16);hide(true);hide(false);tick(16);
  assert.equal(starts.length,1);assert.equal(x.gameClock(),clock);
  press();assert.equal(vm.runInNewContext('dragItem?.pointerId',x),1);
  delete x.window.visualViewport;
  x.finishToHome();x.requestGameStart();
  const stale=[...callbacks.values()][0];
  x.finishToHome();x.requestGameStart();stale.fn();go.fn();
  assert.equal(x.el.countdownNumber.textContent,'3');
  step(700,'2');step(700,'1');step(700,'go');
  const late=[...callbacks.values()][0];
  d.hidden=true;callbacks.clear();late.fn();assert.equal(starts.length,1);
  hide(false);late.fn();step(700,'go');
  assert.equal(starts.length,1);
  tick(50);tick(50);tick(50);
  tick(15); // y=-24.12px: only the 50px target has entered the field.
  assert.equal(starts.length,1,'even the larger tile has not shown its center yet');
  for(let i=0;i<10&&!starts[1];i++)tick(50);
  assert.deepEqual(starts[1],['3',now,'game']);
  x.finishToHome();
  x.window.crypto.randomUUID=()=>{throw Error('unavailable')};
  x.requestGameStart();step(700,'2');step(700,'1');step(700,'go');step(700,'go');
  for(let n=0;n<13;n++)tick(50);
  assert.equal(nodes.length,3);
  assert.equal(vm.runInNewContext('currentPlay.eligible && currentPlay.playId === null && submission.play === currentPlay',x),true);
  const reached=positions();
  hide(true);tick(50);
  assert.notDeepEqual(positions(),reached,'post-play movement must not require a UUID');
  assert.equal(starts.length,2,'do not invent a receipt if UUID creation failed');
  console.log('PASS: hidden marks, throttled frames, stale owner, replay, UUID denial',width);
}
