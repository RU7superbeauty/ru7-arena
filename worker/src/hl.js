// Hyperliquid public market data + precomputed indicators.
// Only the public /info endpoint is used: no keys, no orders.
const INFO = 'https://api.hyperliquid.xyz/info';

async function info(body, fetchImpl = fetch) {
  const r = await fetchImpl(INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`hyperliquid ${body.type} ${r.status}`);
  return r.json();
}

export async function candles(coin, interval, startTime, endTime = Date.now(), fetchImpl) {
  const rows = await info({ type: 'candleSnapshot', req: { coin, interval, startTime, endTime } }, fetchImpl);
  return rows.map(c => ({ t: c.t, o: +c.o, h: +c.h, l: +c.l, c: +c.c, v: +c.v }));
}

// markets: { KEY: { symbol, dex } }. Builder-deployed (HIP-3) markets live on their own dex and are
// asked for with a `dex` field; their symbols carry the dex prefix, e.g. "xyz:XYZ100".
// Returns only the markets that were found, keyed by KEY.
export async function assetCtxs(markets, fetchImpl) {
  const out = {}, byDex = {};
  for (const [key, m] of Object.entries(markets)) (byDex[m.dex || ''] ??= []).push([key, m]);
  for (const [dex, list] of Object.entries(byDex)) {
    const [meta, ctxs] = await info({ type: 'metaAndAssetCtxs', ...(dex ? { dex } : {}) }, fetchImpl);
    meta.universe.forEach((u, i) => {
      const hit = list.find(([, m]) => u.name === m.symbol || u.name === m.symbol.split(':').pop());
      if (!hit || u.isDelisted) return;
      const x = ctxs[i];
      out[hit[0]] = {
        mark: +x.markPx, mid: +(x.midPx ?? x.markPx), prevDay: +x.prevDayPx, maxLeverage: +u.maxLeverage || null,
        fundingHourly: +x.funding, openInterest: +x.openInterest, premium: +x.premium, dayVolumeUsd: +x.dayNtlVlm,
      };
    });
  }
  return out;
}

const r2 = x => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const sma = (a, n) => (a.length < n ? null : a.slice(-n).reduce((s, x) => s + x, 0) / n);
function rsi(cl, n = 14) {
  if (cl.length <= n) return null;
  let g = 0, l = 0;
  for (let i = cl.length - n; i < cl.length; i++) { const d = cl[i] - cl[i - 1]; d > 0 ? (g += d) : (l -= d); }
  return l === 0 ? 100 : 100 - 100 / (1 + g / l);
}
function atr(cs, n = 14) {
  if (cs.length <= n) return null;
  let s = 0;
  for (let i = cs.length - n; i < cs.length; i++) {
    const p = cs[i - 1].c, c = cs[i];
    s += Math.max(c.h - c.l, Math.abs(c.h - p), Math.abs(c.l - p));
  }
  return s / n;
}
function weekly(daily) {
  const w = new Map();
  for (const c of daily) {
    const d = new Date(c.t), day = (d.getUTCDay() + 6) % 7;
    const k = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
    const x = w.get(k);
    if (!x) w.set(k, { ...c, t: k }); else { x.h = Math.max(x.h, c.h); x.l = Math.min(x.l, c.l); x.c = c.c; }
  }
  return [...w.values()];
}

// One market's numbers for the model, computed from candles. `ctx` is the live context (funding, OI);
// it is null in a backtest, where those were not recorded.
export function indicators(name, d1, h4, h1, last, ctx) {
  const dc = d1.map(c => c.c), w = weekly(d1).map(c => c.c);
  const hi = (cs, n) => Math.max(...cs.slice(-n).map(c => c.h)), lo = (cs, n) => Math.min(...cs.slice(-n).map(c => c.l));
  const day = ctx ? ctx.prevDay : h1.length > 24 ? h1.at(-25).c : null;
  return {
    market: name, price: r2(last), change24hPct: day ? r2((last / day - 1) * 100) : null,
    fundingHourlyPct: ctx ? +(ctx.fundingHourly * 100).toFixed(4) : null, openInterestCoins: ctx ? r2(ctx.openInterest) : null, premiumPct: ctx ? +(ctx.premium * 100).toFixed(4) : null,
    dailyMA: { ma20: r2(sma(dc, 20)), ma60: r2(sma(dc, 60)), ma120: r2(sma(dc, 120)) },
    weeklyMA20: r2(sma(w, 20)), h4MA30: r2(sma(h4.map(c => c.c), 30)), dailyATR14: r2(atr(d1)),
    rsi14: { h1: r2(rsi(h1.map(c => c.c))), h4: r2(rsi(h4.map(c => c.c))), d1: r2(rsi(dc)) },
    range: { d7High: r2(hi(d1, 7)), d7Low: r2(lo(d1, 7)), d30High: r2(hi(d1, 30)), d30Low: r2(lo(d1, 30)) },
    last12h1: h1.slice(-12).map(c => [r2(c.o), r2(c.h), r2(c.l), r2(c.c)]),
    last10d1: d1.slice(-10).map(c => [r2(c.o), r2(c.h), r2(c.l), r2(c.c)]),
  };
}

// Live snapshot handed to the model. Numbers are precomputed so the model does no arithmetic.
export async function snapshot(markets, fetchImpl, now = Date.now()) {
  const H = 3600e3, ctx = await assetCtxs(markets, fetchImpl), out = {};
  for (const [key, m] of Object.entries(markets)) {
    if (!ctx[key]) continue;
    const [d1, h4, h1] = await Promise.all([
      candles(m.symbol, '1d', now - 200 * 24 * H, now, fetchImpl), candles(m.symbol, '4h', now - 60 * 4 * H, now, fetchImpl), candles(m.symbol, '1h', now - 48 * H, now, fetchImpl),
    ]);
    out[key] = indicators(m.name, d1, h4, h1, ctx[key].mark, ctx[key]);
  }
  return out;
}

// ── backtest: history is fetched once, then replayed. Nothing after time t is ever shown at time t. ──
const STEP = { d1: 864e5, h4: 144e5, h1: 36e5, m15: 9e5 };
// Hyperliquid only serves the latest 5000 candles per interval: 15m reaches back ~52 days, 1h ~208 days.
const M15_MAX_DAYS = 45;
export async function history(markets, from, to, fetchImpl) {
  const H = 3600e3, out = {}, fine = to - from <= M15_MAX_DAYS * 24 * H;
  for (const [key, m] of Object.entries(markets)) {
    const [d1, h4, h1, m15] = await Promise.all([
      candles(m.symbol, '1d', from - 200 * 24 * H, to, fetchImpl), candles(m.symbol, '4h', from - 12 * 24 * H, to, fetchImpl),
      candles(m.symbol, '1h', from - 3 * 24 * H, to, fetchImpl), fine ? candles(m.symbol, '15m', from - H, to, fetchImpl) : null,
    ]);
    out[key] = fine ? { d1, h4, h1, m15 } : { d1, h4, h1, px: 'h1' };
  }
  return out;
}
const pathOf = h => (h.px === 'h1' ? [h.h1, STEP.h1] : [h.m15, STEP.m15]);
export function asOf(hist, key, name, t) {
  const h = hist[key]; if (!h) return null;
  const closed = (cs, step) => cs.filter(c => c.t + step <= t);          // only candles that had fully closed by t
  const [px, step] = pathOf(h);
  const last = px.find(c => c.t === t)?.o ?? closed(px, step).at(-1)?.c;
  if (!(last > 0)) return null;
  return { price: last, snap: indicators(name, closed(h.d1, STEP.d1), closed(h.h4, STEP.h4), closed(h.h1, STEP.h1), last, null) };
}
export const pathBetween = (hist, key, a, b) => { const h = hist[key]; if (!h) return []; const [px, step] = pathOf(h); return px.filter(c => c.t >= a && c.t + step <= b); };

// High/low path since the last tick, for stop / take-profit checks. `coin` is the Hyperliquid symbol.
export async function pathSince(coin, since, fetchImpl, now = Date.now()) {
  const cs = await candles(coin, '5m', Math.max(since, now - 6 * 3600e3), now, fetchImpl);
  return cs.filter(c => c.t + 5 * 60e3 > since);
}
