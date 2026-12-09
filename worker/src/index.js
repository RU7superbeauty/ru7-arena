// Donut KOL paper-trading Worker.
// Paper only: reads Hyperliquid public market data, never signs or sends an order.
import limits from './limits.json';
import prompts from './prompts.json';
import modelsDefault from './models.json';
import marketsDefault from './markets.json';
import * as hl from './hl.js';
import * as eng from './engine.js';
import { buildMessages, parseDecision, callModel, RateLimited } from './llm.js';

const MAX_RUNS = 200, MIN_INTERVAL = 15, INDEX_MAX = 400;
const promptOf = Object.fromEntries(prompts.map(p => [p.id, p]));

// ALLOWED_ORIGIN may list several origins separated by commas; the caller's origin is echoed when it is on the list.
const cors = env => ({
  'access-control-allow-origin': env.__origin || String(env.ALLOWED_ORIGIN || '*').split(',')[0].trim(), 'vary': 'origin',
  'access-control-allow-headers': 'content-type,x-run-key',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
});
const json = (env, body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...cors(env) } });

function models(env) {
  // MODELS secret/var overrides the file: [{"key","label","openrouter","reasoning"?,"disabled"?}]
  // disabled: the current OpenRouter key is refused by that provider; the model stays listed but cannot be started
  let list = modelsDefault;
  try { if (env.MODELS) list = JSON.parse(env.MODELS); } catch {}
  return list.map(m => ({ ...m, ready: !!m.openrouter && !m.disabled }));
}

// MARKETS var overrides the file: {"KEY":{"symbol","dex","name","class","feePct","slipPct"}}
function allMarkets(env) { try { if (env.MARKETS) return JSON.parse(env.MARKETS); } catch {} return marketsDefault; }
const marketsFor = (env, L) => Object.fromEntries(L.coins.filter(k => allMarkets(env)[k]).map(k => [k, allMarkets(env)[k]]));
const pricesOf = ctx => Object.fromEntries(Object.entries(ctx).map(([k, v]) => [k, v.mark]));

const getIndex = async env => JSON.parse((await env.RUNS.get('index')) || '[]');
const getRun = async (env, id) => JSON.parse((await env.RUNS.get(`run:${id}`)) || 'null');
// sum:<id> keeps the list endpoint cheap: it reads small summaries instead of every full run
const putRun = async (env, run) => { await env.RUNS.put(`run:${run.id}`, JSON.stringify(run)); await env.RUNS.put(`sum:${run.id}`, JSON.stringify(summary(run))); };
async function getSummary(env, id) {
  const s = await env.RUNS.get(`sum:${id}`);
  if (s) return JSON.parse(s);
  const r = await getRun(env, id);
  if (!r) return null;
  const out = summary(r);
  await env.RUNS.put(`sum:${id}`, JSON.stringify(out));
  return out;
}

function summary(run) {
  const eq = run.equity.at(-1)[1], closed = run.trades, wins = closed.filter(t => t.pnl > 0).length;
  const acts = run.decisions.flatMap(d => d.log).filter(l => l.ask?.type === 'open');
  return {
    mode: run.mode || 'paper', bt: run.bt ? { from: run.bt.from, to: run.bt.to, days: Math.round((run.bt.to - run.bt.from) / 864e5), pct: Math.min(100, Math.round(run.bt.done / run.bt.total * 100)) } : null,
    id: run.id, trader: run.trader, traderName: limits[run.trader].name, model: run.model, modelLabel: run.modelLabel,
    status: run.status, haltReason: run.haltReason, createdAt: run.createdAt, startedAt: run.startedAt || run.createdAt, intervalMin: run.intervalMin,
    capital: run.capital, equity: eq, returnPct: +((eq / run.capital - 1) * 100).toFixed(2),
    maxDrawdownPct: +maxDD(run.equity).toFixed(2), trades: closed.length, winRatePct: closed.length ? Math.round(wins / closed.length * 100) : null,
    openPositions: run.positions.length, decisions: run.decisions.length,
    opensAsked: acts.length, opensModelBasis: acts.filter(l => l.ask.basis !== 'rule').length,
    opensTrimmed: acts.filter(l => l.result === 'filled' && l.notes.length).length, opensRejected: acts.filter(l => l.result === 'rejected').length,
  };
}
function maxDD(eq) { let peak = -Infinity, dd = 0; for (const [, v] of eq) { peak = Math.max(peak, v); dd = Math.max(dd, (1 - v / peak) * 100); } return dd; }

// Ask the model once and pass its answer through the risk gate. Used by live paper runs and by backtests.
async function decide(env, run, M, prices, market, now, fetchImpl) {
  const L = run.limits, m = models(env).find(x => x.key === run.model), entry = { at: now, kind: 'model', view: '', log: [] };
  try {
    if (!m?.openrouter) throw new Error(`模型 ${run.modelLabel} 还没配置 OpenRouter 的模型 ID`);
    if (!env.OPENROUTER_API_KEY) throw new Error('没有配置 OPENROUTER_API_KEY');
    const eq = eng.equityOf(run, prices);
    const account = {
      equity: +eq.toFixed(2), startCapital: run.capital, accountLeverage: +(eng.notionalOf(run, prices) / eq).toFixed(2),
      drawdownFromPeakPct: +((1 - eq / run.peak) * 100).toFixed(2),
      positions: run.positions.map(p => ({ coin: p.coin, side: p.side, entry: +p.entry.toFixed(2), sizeUsd: +(p.size * (prices[p.coin] ?? p.entry)).toFixed(0), leverage: p.lev, stop: +p.stop.toFixed(2),
        takeProfit: p.tps.filter(t => !t.done), unrealizedUsd: +eng.unrealized(p, prices[p.coin] ?? p.entry).toFixed(2), hoursHeld: +((now - p.openedAt) / 3600e3).toFixed(1) })),
      last5Closed: run.trades.slice(-5).map(t => ({ coin: t.coin, side: t.side, pnl: t.pnl, why: t.why })),
    };
    const messages = buildMessages({ agentPrompt: promptOf[run.trader].agent, traderName: L.name, limits: L, markets: M, account, market, notes: run.notesForNext, nowIso: new Date(now).toISOString() });
    const out = await callModel({ apiKey: env.OPENROUTER_API_KEY, model: m.openrouter, messages, reasoning: m.reasoning || null, fetchImpl });
    run.usage.calls++;
    const d = parseDecision(out.text);
    if (!d) throw new Error('模型没有返回可解析的 JSON');
    entry.view = String(d.view || '').slice(0, 600);
    entry.log = eng.applyDecision(run, d, prices, now);
    run.notesForNext = String(d.notes_for_next || '').slice(0, 400);
    eng.mark(run, prices, now);
  } catch (err) {
    run.usage.errors++;
    entry.kind = 'error'; entry.view = String(err.message || err).slice(0, 300);
    if (err instanceof RateLimited) entry.rateLimited = true;
  }
  return entry;
}

// ── backtest ──
async function btHistory(env, run, fetchImpl) {
  const k = `bth:${run.bt.from}:${run.bt.to}`;
  let h = JSON.parse((await env.RUNS.get(k)) || 'null');
  if (!h) { h = await hl.history(marketsFor(env, run.limits), run.bt.from, run.bt.to, fetchImpl); await env.RUNS.put(k, JSON.stringify(h), { expirationTtl: 14 * 86400 }); }
  return h;
}
// Replays up to `steps` decisions. At each step the model sees only candles that had closed by that moment.
export async function advanceBacktest(env, run, steps = 3, { fetchImpl = fetch } = {}) {
  if (run.status !== 'running' || run.mode !== 'backtest') return run;
  run.bt.touched = Date.now();
  const M = marketsFor(env, run.limits), hist = await btHistory(env, run, fetchImpl);
  run.markets = Object.fromEntries(Object.entries(M).map(([k, m]) => [k, { class: m.class, feePct: m.feePct, slipPct: m.slipPct, maxLev: run.bt.maxLev?.[k] ?? null }]));
  for (let i = 0; i < steps && run.status === 'running'; i++) {
    const now = run.bt.cursor, paths = {}, prices = {}, market = {};
    for (const p of run.positions) paths[p.coin] ??= hl.pathBetween(hist, p.coin, run.lastTickAt, now);
    const events = eng.checkPaths(run, paths, now);
    for (const [k, m] of Object.entries(M)) { const a = hl.asOf(hist, k, m.name, now); if (a) { prices[k] = a.price; market[k] = a.snap; } }
    eng.mark(run, prices, now); run.lastTickAt = now;
    if (events.length) run.decisions.push({ at: now, kind: 'engine', view: events.join('；'), log: [] });
    if (run.status !== 'running') break;
    if (now >= run.bt.to) {
      eng.applyDecision(run, { actions: run.positions.map(p => ({ type: 'close', coin: p.coin, pct: 100, reason: '回测结束' })) }, prices, now);
      eng.mark(run, prices, now); run.status = 'done'; run.haltReason = '回测跑完'; break;
    }
    const entry = await decide(env, run, M, prices, market, now, fetchImpl);
    if (entry.rateLimited) break; // retry this same moment on the next advance instead of skipping the decision
    run.decisions.push(entry);
    if (run.decisions.length > 300) run.decisions = run.decisions.slice(-300);
    run.lastDecisionAt = now; run.bt.done++; run.bt.cursor = Math.min(run.bt.to, now + run.intervalMin * 60e3);
  }
  return run;
}

export async function tickRun(env, run, { now = Date.now(), fetchImpl = fetch, market = null, forceDecision = false } = {}) {
  const L = run.limits, M = marketsFor(env, L);
  // 1) stops / take-profits along the path since the last tick
  const paths = {};
  for (const p of run.positions) if (M[p.coin]) paths[p.coin] ??= await hl.pathSince(M[p.coin].symbol, run.lastTickAt, fetchImpl, now);
  const events = eng.checkPaths(run, paths, now);
  const ctx = await hl.assetCtxs(M, fetchImpl), prices = pricesOf(ctx);
  // keep per-market assumptions and the exchange's own leverage cap on the run
  run.markets = Object.fromEntries(Object.entries(M).map(([k, m]) => [k, { class: m.class, feePct: m.feePct, slipPct: m.slipPct, maxLev: ctx[k]?.maxLeverage ?? null }]));
  const missing = Object.keys(M).filter(k => !ctx[k]);
  eng.mark(run, prices, now);
  run.lastTickAt = now;
  if (events.length) run.decisions.push({ at: now, kind: 'engine', view: events.join('；'), log: [] });

  // 2) model decision, at the run's own interval
  const due = forceDecision || now - run.lastDecisionAt >= run.intervalMin * 60e3 - 30e3;
  if (run.status === 'running' && due) {
    run.lastDecisionAt = now;
    let entry;
    try { market ??= await hl.snapshot(M, fetchImpl, now); if (missing.length) market._unavailable = missing; entry = await decide(env, run, M, prices, market, now, fetchImpl); }
    catch (err) { run.usage.errors++; entry = { at: now, kind: 'error', view: '行情没取到：' + String(err.message || err).slice(0, 200), log: [] }; }
    run.decisions.push(entry);
    if (run.decisions.length > 300) run.decisions = run.decisions.slice(-300);
  }
  return run;
}

async function authed(req, env) { return !!env.RUN_KEY && req.headers.get('x-run-key') === env.RUN_KEY; }

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, '');
    const allow = String(env.ALLOWED_ORIGIN || '*').split(',').map(x => x.trim()), origin = req.headers.get('origin');
    env = { ...env, __origin: allow.includes('*') ? '*' : allow.includes(origin) ? origin : allow[0] };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors(env) });
    try {
      if (req.method === 'GET' && path === '/api/config')
        return json(env, { mode: 'paper', markets: Object.entries(allMarkets(env)).map(([key, m]) => ({ key, name: m.name, symbol: m.symbol, feePct: m.feePct, slipPct: m.slipPct })), models: models(env).map(({ key, label, ready }) => ({ key, label, ready })), limits, minIntervalMin: MIN_INTERVAL });

      if (req.method === 'GET' && path === '/api/runs') {
        const ids = await getIndex(env);
        return json(env, (await Promise.all(ids.map(id => getSummary(env, id)))).filter(Boolean));
      }
      const m = path.match(/^\/api\/runs\/([a-z0-9]+)(?:\/(stop|tick|advance))?$/);
      if (m && req.method === 'GET' && !m[2]) {
        const r = await getRun(env, m[1]);
        if (!r) return json(env, { error: '没有这次运行' }, 404);
        return json(env, { summary: summary(r), positions: r.positions, trades: r.trades.slice(-100), decisions: r.decisions.slice(-60), equity: r.equity, limits: r.limits, notesForNext: r.notesForNext });
      }

      if (req.method === 'POST') {
        if (!(await authed(req, env))) return json(env, { error: '口令不对' }, 401);
        if (path === '/api/runs') {
          const b = await req.json();
          const L = limits[b.trader], mm = models(env).find(x => x.key === b.model);
          if (!L) return json(env, { error: '没有这位交易员' }, 400);
          if (!mm) return json(env, { error: '没有这个模型' }, 400);
          if (!mm.ready) return json(env, { error: `${mm.label} 还没配置 OpenRouter 的模型 ID` }, 400);
          const capital = Math.min(1e7, Math.max(100, +b.capital || 10000));
          const intervalMin = Math.min(1440, Math.max(MIN_INTERVAL, +b.intervalMin || 60));
          const ids = await getIndex(env);
          const live = (await Promise.all(ids.map(id => getSummary(env, id)))).filter(r => r?.status === 'running').length;
          if (live >= MAX_RUNS) return json(env, { error: `同时最多跑 ${MAX_RUNS} 个，先停掉几个` }, 400);
          const now = Date.now(), id = now.toString(36) + Math.random().toString(36).slice(2, 6);
          if (b.mode === 'backtest') {
            // only recent history: a model may have seen older prices during training
            const days = [3, 7, 14, 30, 90, 180].includes(+b.days) ? +b.days : 7, step = Math.max(60, intervalMin), to = Math.floor(now / 36e5) * 36e5, from = to - days * 864e5, M = marketsFor(env, L);
            const run = eng.newRun({ id, trader: b.trader, model: mm.key, modelLabel: mm.label, capital, intervalMin: step, limits: L, markets: M, now: from });
            const ctx = await hl.assetCtxs(M);
            run.mode = 'backtest'; run.startedAt = now;
            run.bt = { from, to, cursor: from, done: 0, total: Math.ceil((to - from) / (step * 60e3)), maxLev: Object.fromEntries(Object.entries(ctx).map(([k, v]) => [k, v.maxLeverage])) };
            await btHistory(env, run, fetch);
            await putRun(env, run); await env.RUNS.put('index', JSON.stringify([id, ...ids].slice(0, INDEX_MAX)));
            return json(env, summary(run), 201);
          }
          let run = eng.newRun({ id, trader: b.trader, model: mm.key, modelLabel: mm.label, capital, intervalMin, limits: L, markets: marketsFor(env, L), now });
          run = await tickRun(env, run, { now, forceDecision: true });
          await putRun(env, run); await env.RUNS.put('index', JSON.stringify([id, ...ids].slice(0, INDEX_MAX)));
          return json(env, summary(run), 201);
        }
        if (m && m[2]) {
          let r = await getRun(env, m[1]);
          if (!r) return json(env, { error: '没有这次运行' }, 404);
          if (m[2] === 'stop') {
            const ctx = r.mode === 'backtest' ? {} : await hl.assetCtxs(marketsFor(env, r.limits)), now = r.mode === 'backtest' ? r.lastTickAt : Date.now(), prices = pricesOf(ctx);
            for (const p of r.positions) prices[p.coin] ??= p.entry; // no quote right now: close flat rather than leave it open
            eng.applyDecision(r, { actions: r.positions.map(p => ({ type: 'close', coin: p.coin, pct: 100, reason: '手动停止' })) }, prices, now);
            eng.mark(r, prices, now); r.status = 'stopped'; r.haltReason = '手动停止';
          } else if (m[2] === 'advance' || r.mode === 'backtest') r = await advanceBacktest(env, r, Math.min(6, Math.max(1, +url.searchParams.get('n') || 3)));
          else r = await tickRun(env, r, { forceDecision: true });
          await putRun(env, r);
          return json(env, summary(r));
        }
      }
      return json(env, { error: 'not found' }, 404);
    } catch (err) { return json(env, { error: String(err.message || err) }, 500); }
  },

  // Cron every 5 minutes: check stops for every live run, ask the model when a run is due.
  async scheduled(_evt, env, ctx) {
    ctx.waitUntil((async () => {
      for (const id of await getIndex(env)) {
        const r = await getRun(env, id);
        if (!r || r.status !== 'running') continue;
        if (r.mode === 'backtest' && Date.now() - (r.bt.touched || 0) < 240e3) continue; // someone is already pushing it
        try { await putRun(env, r.mode === 'backtest' ? await advanceBacktest(env, r, 6) : await tickRun(env, r)); } catch (e) { console.log('tick failed', id, String(e)); }
      }
    })());
  },
};
