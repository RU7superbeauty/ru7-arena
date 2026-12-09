// Offline test: fake Hyperliquid + fake model, real engine and gate.
import assert from 'node:assert/strict';
import limits from '../src/limits.json';
import marketsCfg from '../src/markets.json';
import * as eng from '../src/engine.js';
import { parseDecision, buildMessages } from '../src/llm.js';
import worker, { tickRun } from '../src/index.js';

let pass = 0;
const ok = (name, fn) => { fn(); pass++; console.log('  ok  ' + name); };
const T0 = Date.UTC(2026, 11, 4, 0, 0, 0);
const MK = Object.fromEntries(Object.entries(marketsCfg).map(([k, m]) => [k, { class: m.class, feePct: m.feePct, slipPct: m.slipPct, maxLev: k === 'BTC' ? 40 : 20 }]));
const mk = (trader, capital = 10000) => eng.newRun({ id: 't', trader, model: 'm', modelLabel: 'M', capital, intervalMin: 60, limits: limits[trader], markets: structuredClone(MK), now: T0 });
const open = (o = {}) => ({ type: 'open', coin: 'BTC', side: 'long', leverage: 3, margin_pct: 20, stop: 98000, basis: 'model', ...o });
const P = { BTC: 100000, NDX: 25000, GOLD: 4000 };

console.log('risk gate');
ok('leverage above the trader cap is clipped (半木夏 2x)', () => {
  const r = mk('banmuxia');
  const [l] = eng.applyDecision(r, { actions: [open({ leverage: 50, margin_pct: 100, stop: 99000 })] }, P, T0);
  assert.equal(l.result, 'filled'); assert.equal(l.fill.lev, 2);
  assert.ok(eng.notionalOf(r, P) / eng.equityOf(r, P) <= 2.0001);
});
ok('risk per trade: stop loss costs at most 2% of equity', () => {
  const r = mk('banmuxia');
  eng.applyDecision(r, { actions: [open({ leverage: 2, margin_pct: 100, stop: 98000 })] }, P, T0);
  const p = r.positions[0];
  eng.checkPaths(r, { BTC: [{ t: T0, o: 100000, h: 100100, l: 97000, c: 97500 }] }, T0 + 1);
  assert.equal(r.positions.length, 0); assert.equal(r.trades[0].why, '止损');
  const lossPct = (10000 - r.cash) / 10000 * 100;
  assert.ok(lossPct <= 2.05 && lossPct > 1.5, 'loss ' + lossPct);
  assert.ok(p.stop === 98000 || Math.abs(p.stop - 98000) < 30);
});
ok('stop distance is tightened to the trader max (半木夏 3%)', () => {
  const r = mk('banmuxia');
  const [l] = eng.applyDecision(r, { actions: [open({ stop: 90000 })] }, P, T0);
  assert.ok(Math.abs(l.fill.stop - 100020 * 0.97) < 5); assert.ok(l.notes.some(n => n.includes('3%')));
});
ok('open without a valid stop is rejected', () => {
  const r = mk('xy_xtony');
  assert.equal(eng.applyDecision(r, { actions: [open({ stop: 0 })] }, P, T0)[0].result, 'rejected');
  assert.equal(eng.applyDecision(r, { actions: [open({ stop: 101000 })] }, P, T0)[0].result, 'rejected');
  assert.equal(r.positions.length, 0);
});
ok('only BTC, NDX and GOLD can be traded; ETH and SOL are rejected', () => {
  const r = mk('xy_xtony');
  for (const coin of ['ETH', 'SOL', 'HYPE']) assert.equal(eng.applyDecision(r, { actions: [open({ coin, stop: 1 })] }, { ...P, ETH: 4000, SOL: 200, HYPE: 30 }, T0)[0].result, 'rejected');
  assert.deepEqual(limits.xy_xtony.coins, ['BTC', 'NDX', 'GOLD']);
  for (const coin of ['NDX', 'GOLD']) assert.equal(eng.applyDecision(mk('xy_xtony'), { actions: [open({ coin, stop: P[coin] * 0.99 })] }, P, T0)[0].result, 'filled');
});
ok('account leverage cap holds across several opens (0xtony 3x)', () => {
  const r = mk('xy_xtony');
  for (const coin of ['BTC', 'NDX', 'GOLD', 'BTC'])
    eng.applyDecision(r, { actions: [open({ coin, leverage: 10, margin_pct: 100, stop: P[coin] * 0.999 })] }, P, T0);
  assert.ok(eng.notionalOf(r, P) / eng.equityOf(r, P) <= 3.0001);
});
ok('slices: margin per trade is one slice (老恶魔 1/8) and 35x is the hard top', () => {
  const r = mk('laoemo');
  const [l] = eng.applyDecision(r, { actions: [open({ leverage: 100, margin_pct: 100, stop: 99000 })] }, P, T0);
  assert.equal(l.fill.lev, 35); assert.ok(l.fill.notional <= 10000 / 8 * 35 + 1);
});
ok('leverage is cut when the stop sits beyond liquidation', () => {
  const r = mk('laoemo');
  const [l] = eng.applyDecision(r, { actions: [open({ leverage: 35, margin_pct: 10, stop: 97100 })] }, P, T0);
  assert.ok(l.fill.lev <= 27 && l.fill.lev * (100020 - 97100) / 100020 <= 0.8);
});
ok('gold and Nasdaq use the main cap, not the altcoin cap (熬鹰 5x)', () => {
  const r = mk('thankUcrypto');
  const a = eng.applyDecision(r, { actions: [open({ coin: 'GOLD', leverage: 9, margin_pct: 5, stop: 3990 }), open({ coin: 'NDX', leverage: 9, margin_pct: 5, stop: 24950 })] }, P, T0);
  assert.equal(a[0].fill.lev, 5); assert.equal(a[1].fill.lev, 5);
});
ok('the exchange leverage cap wins when it is lower (老恶魔 35x → 20x on gold)', () => {
  const r = mk('laoemo');
  const [l] = eng.applyDecision(r, { actions: [open({ coin: 'GOLD', leverage: 35, margin_pct: 5, stop: 3990 })] }, P, T0);
  assert.equal(l.fill.lev, 20); assert.ok(l.notes.some(n => n.includes('交易所')));
});
ok('per-market fee and slippage: a round trip on NDX costs more than on BTC', () => {
  const cost = coin => { const r = mk('xy_xtony'); eng.applyDecision(r, { actions: [open({ coin, leverage: 1, margin_pct: 10, stop: P[coin] * 0.9 })] }, P, T0); eng.applyDecision(r, { actions: [{ type: 'close', coin }] }, P, T0); return 10000 - r.cash; };
  assert.ok(cost('NDX') > cost('BTC') * 1.8, `${cost('NDX')} vs ${cost('BTC')}`);
});
ok('YANGMING.C: no adding once price is 2% against, forced out at 10%', () => {
  const r = mk('yangmingzb');
  eng.applyDecision(r, { actions: [open({ side: 'short', stop: 115000, leverage: 2, margin_pct: 5 })] }, P, T0);
  const a = eng.applyDecision(r, { actions: [open({ side: 'short', stop: 115000, leverage: 2, margin_pct: 5 })] }, { ...P, BTC: 103000 }, T0);
  assert.equal(a[0].result, 'rejected');
  const ev = eng.checkPaths(r, { BTC: [{ t: T0, o: 103000, h: 111000, l: 102000, c: 110500 }] }, T0 + 1);
  assert.equal(r.positions.length, 0); assert.ok(ev[0].includes('反向'));
});
ok('予与: no adding to a losing position at all', () => {
  const r = mk('yuyuvkx');
  eng.applyDecision(r, { actions: [open({ leverage: 2, margin_pct: 5 })] }, P, T0);
  assert.equal(eng.applyDecision(r, { actions: [open({ leverage: 2, margin_pct: 5 })] }, { ...P, BTC: 99500 }, T0)[0].result, 'rejected');
  assert.equal(eng.applyDecision(r, { actions: [open({ leverage: 2, margin_pct: 5, stop: 100500 })] }, { ...P, BTC: 101500 }, T0)[0].result, 'filled');
});
ok('Vida: no leverage, account stays at or under 1x', () => {
  const r = mk('Vida_BWE');
  for (const coin of ['BTC', 'NDX', 'GOLD']) eng.applyDecision(r, { actions: [open({ coin, leverage: 10, margin_pct: 100, stop: P[coin] * 0.995 })] }, P, T0);
  assert.ok(r.positions.every(p => p.lev === 1)); assert.ok(eng.notionalOf(r, P) / eng.equityOf(r, P) <= 1.0001);
});
ok('stop can only be tightened', () => {
  const r = mk('xy_xtony');
  eng.applyDecision(r, { actions: [open()] }, P, T0);
  assert.equal(eng.applyDecision(r, { actions: [{ type: 'move_stop', coin: 'BTC', stop: 95000 }] }, P, T0)[0].result, 'rejected');
  assert.equal(eng.applyDecision(r, { actions: [{ type: 'move_stop', coin: 'BTC', stop: 99000 }] }, P, T0)[0].result, 'filled');
});
ok('adding to a position cannot loosen its stop', () => {
  const r = mk('xy_xtony');
  eng.applyDecision(r, { actions: [open({ margin_pct: 5, stop: 99000 })] }, P, T0);
  const [wide] = eng.applyDecision(r, { actions: [open({ margin_pct: 5, stop: 95000 })] }, P, T0);
  assert.equal(wide.result, 'filled'); assert.equal(r.positions[0].stop, 99000); assert.ok(wide.notes.some(n => n.includes('放宽')));
  const [tight] = eng.applyDecision(r, { actions: [open({ margin_pct: 5, stop: 99500 })] }, P, T0);
  assert.equal(tight.result, 'filled'); assert.equal(r.positions[0].stop, 99500);
  const s = mk('xy_xtony');
  eng.applyDecision(s, { actions: [open({ side: 'short', margin_pct: 5, stop: 101000 })] }, P, T0);
  eng.applyDecision(s, { actions: [open({ side: 'short', margin_pct: 5, stop: 105000 })] }, P, T0);
  assert.equal(s.positions[0].stop, 101000);
});
ok('take-profit closes the stated share, stop wins inside one candle', () => {
  const r = mk('xy_xtony');
  eng.applyDecision(r, { actions: [open({ take_profit: [{ price: 102000, pct: 50 }] })] }, P, T0);
  const s0 = r.positions[0].size;
  eng.checkPaths(r, { BTC: [{ t: T0, o: 100000, h: 102500, l: 99000, c: 102200 }] }, T0 + 1);
  assert.ok(Math.abs(r.positions[0].size - s0 / 2) < 1e-9); assert.ok(r.trades[0].pnl > 0);
  eng.checkPaths(r, { BTC: [{ t: T0, o: 102000, h: 110000, l: 97000, c: 100000 }] }, T0 + 2);
  assert.equal(r.positions.length, 0); assert.equal(r.trades.at(-1).why, '止损');
});
ok('consecutive stops pause new opens (Bit浪浪: 3 in 2h)', () => {
  const r = mk('bitlanglang');
  for (let i = 0; i < 3; i++) {
    eng.applyDecision(r, { actions: [open({ stop: 99500 })] }, P, T0 + i);
    eng.checkPaths(r, { BTC: [{ t: T0, o: 100000, h: 100050, l: 99000, c: 99100 }] }, T0 + i);
  }
  const a = eng.applyDecision(r, { actions: [open({ stop: 99500 })] }, P, T0 + 10);
  assert.equal(a[0].result, 'rejected'); assert.ok(a[0].notes[0].includes('连续'));
  assert.equal(eng.applyDecision(r, { actions: [open({ stop: 99500 })] }, P, T0 + 121 * 60e3)[0].result, 'filled');
});
ok('drawdown breaker flattens and halts (十老板 10%)', () => {
  const r = mk('zemummy1');
  eng.applyDecision(r, { actions: [open({ leverage: 3, margin_pct: 60, stop: 99000 })] }, P, T0);
  r.cash -= 1100; // simulate earlier losses
  eng.mark(r, P, T0 + 1);
  assert.equal(r.status, 'halted'); assert.equal(r.positions.length, 0);
  assert.equal(eng.applyDecision(r, { actions: [open()] }, P, T0 + 2)[0].result, 'rejected');
});
ok('fees and slippage are charged', () => {
  const r = mk('xy_xtony');
  eng.applyDecision(r, { actions: [open({ stop: 99000 })] }, P, T0);
  eng.applyDecision(r, { actions: [{ type: 'close', coin: 'BTC' }] }, P, T0);
  assert.ok(r.cash < 10000 && r.cash > 9950);
});
ok('every trader has complete limits and sources', () => {
  for (const [id, L] of Object.entries(limits)) {
    assert.ok(L.maxAccountLev > 0 && L.maxTradeLev >= 1 && L.haltDrawdownPct > 0, id);
    assert.ok(L.riskPerTradePct || L.slices, id + ' needs a per-trade loss bound');
    for (const k of ['maxAccountLev', 'maxTradeLev', 'haltDrawdownPct']) assert.ok(L.src[k], id + ' ' + k);
  }
});

console.log('prompt');
ok('parseDecision tolerates wrapping text and rejects junk', () => {
  assert.equal(parseDecision('好的：```json\n{"actions":[]}\n```').actions.length, 0);
  assert.equal(parseDecision('no json'), null); assert.equal(parseDecision('{bad'), null);
});
ok('system prompt carries the caps and the rule/model split', () => {
  const [s] = buildMessages({ agentPrompt: 'AGENT', traderName: '半木夏', limits: limits.banmuxia, markets: marketsCfg, account: {}, market: {}, notes: '', nowIso: 'x' });
  for (const w of ['账户实际杠杆上限 2 倍', 'basis: "model"', '不要编他没说过的话', '止损距离不超过开仓价的 3%', 'NDX（纳斯达克 100 指数永续）', 'GOLD（黄金永续）', '不要硬套到纳指和黄金上']) assert.ok(s.content.includes(w), w);
});

console.log('worker end to end (fake market, fake model)');
function fakeWorld() {
  const w = { px: { BTC: 100000, ETH: 4000, 'xyz:XYZ100': 25000, 'xyz:GOLD': 4000 }, reply: null, calls: [], kv: new Map(), orders: 0, metaDex: [], candleCoins: new Set() };
  w.env = {
    RUN_KEY: 'k', OPENROUTER_API_KEY: 'sk-test', ALLOWED_ORIGIN: 'https://artifact.donutlabs.dev',
    MODELS: JSON.stringify([{ key: 'a', label: 'Model A', openrouter: 'vendor/a' }, { key: 'b', label: 'Model B', openrouter: '' }]),
    RUNS: { get: async k => w.kv.get(k) ?? null, put: async (k, v) => void w.kv.set(k, v) },
  };
  w.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).includes('hyperliquid')) {
      if (String(url).endsWith('/exchange')) { w.orders++; throw new Error('order endpoint must never be called'); }
      if (body.type === 'metaAndAssetCtxs') {
        w.metaDex.push(body.dex || '');
        const u = Object.keys(w.px).filter(n => (body.dex ? n.startsWith(body.dex + ':') : !n.includes(':')));
        return Response.json([{ universe: u.map(name => ({ name, maxLeverage: name === 'BTC' ? 40 : 20 })) }, u.map(c => ({ markPx: String(w.px[c]), midPx: String(w.px[c]), prevDayPx: String(w.px[c] * 0.99), funding: '0.0000125', openInterest: '1000', premium: '0.0001', dayNtlVlm: '1e9' }))]);
      }
      if (body.type === 'candleSnapshot') {
        const { coin, interval, startTime, endTime } = body.req; w.candleCoins.add(coin); const step = { '1d': 864e5, '4h': 144e5, '1h': 36e5, '15m': 9e5, '5m': 3e5 }[interval], out = [];
        const P = t => (w.trend && coin === 'BTC' ? 100000 + (t - w.trend.t0) / 36e5 * 100 : w.px[coin]);
        for (let t = Math.ceil(startTime / step) * step; t + (w.trend ? step : 0) <= endTime; t += step) { const o = P(t), c = w.trend ? P(t + step) : o; out.push({ t, o: String(o), h: String(Math.max(o, c) * (w.spike?.h ?? (w.trend ? 1 : 1.001))), l: String(Math.min(o, c) * (w.spike?.l ?? (w.trend ? 1 : 0.999))), c: String(c), v: '1' }); }
        return Response.json(out);
      }
    }
    if (String(url).includes('openrouter')) {
      w.calls.push(body);
      return Response.json({ choices: [{ message: { content: JSON.stringify(typeof w.reply === 'function' ? w.reply(body) : w.reply) } }], usage: { total_tokens: 1 } });
    }
    throw new Error('unexpected fetch ' + url);
  };
  return w;
}
const w = fakeWorld(), realFetch = globalThis.fetch;
globalThis.fetch = w.fetch;
const call = (path, method = 'GET', body, key = 'k') => worker.fetch(new Request('https://w.test' + path, { method, headers: { 'content-type': 'application/json', 'x-run-key': key }, body: body ? JSON.stringify(body) : undefined }), w.env);

const cfg = await (await call('/api/config')).json();
ok('config lists models, markets and limits', () => { assert.equal(cfg.mode, 'paper'); assert.deepEqual(cfg.models.map(m => m.ready), [true, false]); assert.equal(Object.keys(cfg.limits).length, 22); assert.deepEqual(cfg.markets.map(m => m.key), ['BTC', 'NDX', 'GOLD']); });
const bad = await call('/api/runs', 'POST', { trader: 'banmuxia', model: 'a' }, 'wrong');
ok('starting a run needs the passphrase', () => assert.equal(bad.status, 401));
w.env.ALLOWED_ORIGIN = 'https://artifact.donutlabs.dev, https://arena.ru7.one';
const o1 = await worker.fetch(new Request('https://w.test/api/config', { headers: { origin: 'https://arena.ru7.one' } }), w.env), o2 = await worker.fetch(new Request('https://w.test/api/config', { headers: { origin: 'https://evil.example' } }), w.env);
ok('several allowed origins: a listed origin is echoed, an unlisted one is not', () => { assert.equal(o1.headers.get('access-control-allow-origin'), 'https://arena.ru7.one'); assert.equal(o2.headers.get('access-control-allow-origin'), 'https://artifact.donutlabs.dev'); });
const notReady = await call('/api/runs', 'POST', { trader: 'banmuxia', model: 'b' });
ok('a model without an OpenRouter id cannot be started', () => assert.equal(notReady.status, 400));

w.reply = { view: '回踩不破，试多', actions: [{ type: 'open', coin: 'BTC', side: 'long', leverage: 20, margin_pct: 80, stop: 97500, take_profit: [{ price: 104000, pct: 50 }], basis: 'model', reason: 'x' }], notes_for_next: '等 104000' };
const started = await (await call('/api/runs', 'POST', { trader: 'banmuxia', model: 'a', capital: 10000, intervalMin: 60 })).json();
let detail = await (await call('/api/runs/' + started.id)).json();
ok('first decision runs at start, is clipped to 2x, and is logged with the reason', () => {
  assert.equal(detail.positions.length, 1); assert.equal(detail.positions[0].lev, 2);
  const l = detail.decisions.at(-1).log[0];
  assert.equal(l.ask.leverage, 20); assert.ok(l.notes.length >= 1); assert.equal(detail.summary.opensModelBasis, 1); assert.equal(detail.summary.opensTrimmed, 1);
});
ok('market data for Nasdaq and gold is read from the xyz dex with prefixed symbols', () => {
  assert.ok(w.metaDex.includes('xyz') && w.metaDex.includes(''));
  for (const c of ['BTC', 'xyz:XYZ100', 'xyz:GOLD']) assert.ok(w.candleCoins.has(c), c);
  const sent = JSON.parse(w.calls[0].messages[1].content.split('行情和指标（已算好，直接用）：\n')[1].split('\n\n上一次')[0]);
  assert.deepEqual(Object.keys(sent), ['BTC', 'NDX', 'GOLD']); assert.equal(sent.NDX.price, 25000);
});
ok('the model was sent the trader prompt and the caps, with the configured model id', () => {
  assert.equal(w.calls[0].model, 'vendor/a');
  assert.ok(w.calls[0].messages[0].content.includes('半木夏')); assert.ok(w.calls[0].messages[0].content.includes('账户实际杠杆上限 2 倍'));
});
// cron: price falls through the stop between ticks
w.px.BTC = 96000; w.spike = { h: 1.0, l: 0.99 }; w.reply = { view: '观望', actions: [{ type: 'hold' }], notes_for_next: '' };
w.candleCoins.clear();
let run = JSON.parse(w.kv.get('run:' + started.id));
run = await tickRun(w.env, run, { now: run.lastTickAt + 5 * 60e3, fetchImpl: w.fetch });
ok('cron tick fills the stop at the stop price and does not call the model early', () => {
  assert.equal(run.positions.length, 0); assert.equal(run.trades[0].why, '止损'); assert.equal(w.calls.length, 1);
  assert.ok(run.equity.at(-1)[1] > 9790 && run.equity.at(-1)[1] < 10000);
});
run = await tickRun(w.env, run, { now: run.lastDecisionAt + 60 * 60e3, fetchImpl: w.fetch });
ok('the model is asked again once the interval has passed', () => assert.equal(w.calls.length, 2));
w.reply = { view: '黄金回踩', actions: [{ type: 'open', coin: 'GOLD', side: 'long', leverage: 2, margin_pct: 10, stop: 3920, basis: 'model', reason: 'x' }], notes_for_next: '' };
run = await tickRun(w.env, run, { now: run.lastDecisionAt + 60 * 60e3, fetchImpl: w.fetch });
w.px['xyz:GOLD'] = 3900;
run = await tickRun(w.env, run, { now: run.lastTickAt + 5 * 60e3, fetchImpl: w.fetch });
ok('a gold position opens, then stops out on the xyz:GOLD price path', () => { const g = run.trades.at(-1); assert.equal(g.coin, 'GOLD'); assert.equal(g.why, '止损'); assert.ok(w.candleCoins.has('xyz:GOLD')); assert.equal(run.positions.length, 0); });
w.reply = 'not json at all';
run = await tickRun(w.env, run, { now: run.lastDecisionAt + 60 * 60e3, fetchImpl: w.fetch });
ok('a bad model reply is logged as an error and changes nothing', () => { assert.equal(run.decisions.at(-1).kind, 'error'); assert.equal(run.positions.length, 0); });
const stopped = await (await call('/api/runs/' + started.id + '/stop', 'POST')).json();
ok('stop flattens and marks the run stopped', () => assert.equal(stopped.status, 'stopped'));

console.log('backtest');
const T1 = Math.floor(Date.now() / 36e5) * 36e5, F1 = T1 - 3 * 864e5, pAt = t => 100000 + (t - F1) / 36e5 * 100;
w.spike = null; w.trend = { t0: F1 }; w.calls.length = 0;
w.reply = () => (w.calls.length === 1 ? { view: '趋势向上，试多', actions: [{ type: 'open', coin: 'BTC', side: 'long', leverage: 2, margin_pct: 20, stop: 98000, basis: 'model', reason: 'x' }], notes_for_next: '' } : { view: '拿着', actions: [{ type: 'hold' }], notes_for_next: '' });
const bt = await (await call('/api/runs', 'POST', { trader: 'banmuxia', model: 'a', mode: 'backtest', days: 3, intervalMin: 240, capital: 10000 })).json();
ok('creating a backtest fetches history once and calls no model', () => { assert.equal(bt.mode, 'backtest'); assert.equal(bt.bt.pct, 0); assert.equal(bt.bt.days, 3); assert.equal(w.calls.length, 0); assert.ok([...w.kv.keys()].some(k => k.startsWith('bth:'))); });
let btS = bt; for (let i = 0; i < 12 && btS.status === 'running'; i++) btS = await (await call('/api/runs/' + bt.id + '/advance?n=6', 'POST')).json();
const btD = await (await call('/api/runs/' + bt.id)).json();
ok('the backtest runs to the end of the window: one model call per step', () => { assert.equal(btS.status, 'done'); assert.equal(btS.bt.pct, 100); assert.equal(w.calls.length, 18); });
ok('no look-ahead: at each step the model only sees prices up to that moment', () => {
  w.calls.forEach((c, k) => {
    const tk = F1 + k * 4 * 36e5, sent = JSON.parse(c.messages[1].content.split('行情和指标（已算好，直接用）：\n')[1].split('\n\n上一次')[0]).BTC;
    assert.ok(Math.abs(sent.price - pAt(tk)) < 0.02, `step ${k}: ${sent.price} vs ${pAt(tk)}`);
    const seen = Math.max(...sent.last12h1.flat(), ...sent.last10d1.flat(), sent.range.d7High, sent.range.d30High);
    assert.ok(seen <= pAt(tk) + 0.02, `step ${k} saw ${seen} > ${pAt(tk)}`);
    assert.ok(c.messages[1].content.includes(new Date(tk).toISOString()));
  });
});
ok('the open position is closed at the end and the equity curve stays inside the window', () => {
  const last = btD.trades.at(-1); assert.equal(last.coin, 'BTC'); assert.ok(last.why.includes('回测结束')); assert.ok(last.pnl > 0);
  assert.equal(btD.positions.length, 0); assert.ok(btD.equity.every(([t]) => t >= F1 && t <= T1)); assert.ok(btD.summary.returnPct > 0);
});
const listed = await (await call('/api/runs')).json();
ok('summaries carry the mode', () => { assert.equal(listed.find(r => r.id === bt.id).mode, 'backtest'); assert.equal(listed.find(r => r.id === started.id).mode, 'paper'); });
ok('no order endpoint was ever called', () => assert.equal(w.orders, 0));
globalThis.fetch = realFetch;
console.log(`\n${pass} checks passed`);
