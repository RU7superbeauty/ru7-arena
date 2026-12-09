// Paper account + risk gate. Pure logic: no network, no storage.
// The model proposes; this file decides what actually gets filled.
export const FEE = 0.00045;      // fallback taker fee per side
export const SLIP = 0.0002;      // fallback slippage per fill
// per-market assumptions come from markets.json via run.markets
const feeOf = (run, coin) => (run.markets?.[coin]?.feePct ?? FEE * 100) / 100;
const slipOf = (run, coin) => (run.markets?.[coin]?.slipPct ?? SLIP * 100) / 100;
const MIN_NOTIONAL = 10;
const LIQ_BUFFER = 0.8;          // stop must sit inside 80% of the liquidation distance

const dir = s => (s === 'long' ? 1 : -1);
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

export function newRun({ id, trader, model, modelLabel, capital, intervalMin, limits, markets = {}, now }) {
  return {
    id, trader, model, modelLabel, status: 'running', haltReason: null,
    createdAt: now, intervalMin, capital, cash: capital, peak: capital,
    positions: [], trades: [], decisions: [], equity: [[now, capital]], stops: [],
    lastDecisionAt: 0, lastTickAt: now, notesForNext: '', limits, markets,
    usage: { calls: 0, errors: 0 },
  };
}

export const unrealized = (p, px) => (px - p.entry) * p.size * dir(p.side);
export function equityOf(run, prices) {
  return run.cash + run.positions.reduce((s, p) => s + unrealized(p, prices[p.coin] ?? p.entry), 0);
}
export const notionalOf = (run, prices) => run.positions.reduce((s, p) => s + p.size * (prices[p.coin] ?? p.entry), 0);

function fillPx(px, side, opening, slip = SLIP) {
  // buying pays up, selling gets less
  const buy = opening ? side === 'long' : side === 'short';
  return px * (1 + (buy ? slip : -slip));
}

function closePart(run, p, frac, px, now, why) {
  const size = frac >= 0.999 ? p.size : p.size * frac;
  const exit = fillPx(px, p.side, false, slipOf(run, p.coin));
  const pnl = (exit - p.entry) * size * dir(p.side);
  const fee = exit * size * feeOf(run, p.coin);
  run.cash += pnl - fee;
  run.trades.push({ coin: p.coin, side: p.side, size: round(size, 6), entry: round(p.entry, 4), exit: round(exit, 4), lev: p.lev,
    pnl: round(pnl - fee), openedAt: p.openedAt, closedAt: now, why, basis: p.basis });
  p.size -= size;
  if (p.size <= 1e-9) run.positions = run.positions.filter(x => x !== p);
  return pnl - fee;
}

// Every tick: walk the 5m path since the last tick. Stop is checked before take-profit (conservative).
export function checkPaths(run, paths, now) {
  const L = run.limits, events = [];
  for (const p of [...run.positions]) {
    for (const c of paths[p.coin] || []) {
      if (!run.positions.includes(p)) break;
      const adverse = p.side === 'long' ? c.l : c.h, favor = p.side === 'long' ? c.h : c.l;
      const hitStop = p.side === 'long' ? adverse <= p.stop : adverse >= p.stop;
      if (hitStop) {
        const r = closePart(run, p, 1, p.stop, now, '止损');
        run.stops.push(now); events.push(`${p.coin} 止损 ${round(r)} U`); break;
      }
      if (L.maxAdverseMovePct) {
        const lim = p.entry * (1 - dir(p.side) * L.maxAdverseMovePct / 100);
        if (p.side === 'long' ? adverse <= lim : adverse >= lim) {
          const r = closePart(run, p, 1, lim, now, `反向波动超过 ${L.maxAdverseMovePct}%`);
          events.push(`${p.coin} 反向 ${L.maxAdverseMovePct}% 强平 ${round(r)} U`); break;
        }
      }
      for (const tp of p.tps) {
        if (tp.done || !run.positions.includes(p)) continue;
        if (p.side === 'long' ? favor >= tp.price : favor <= tp.price) {
          tp.done = true;
          const frac = Math.min(1, (tp.pct / 100) * p.origSize / p.size);
          const r = closePart(run, p, frac, tp.price, now, `止盈 ${tp.pct}%`);
          events.push(`${p.coin} 止盈 ${tp.pct}% ${round(r)} U`);
        }
      }
    }
  }
  return events;
}

export function mark(run, prices, now) {
  const eq = equityOf(run, prices);
  run.peak = Math.max(run.peak, eq);
  run.equity.push([now, round(eq)]);
  if (run.equity.length > 2000) run.equity = run.equity.filter((_, i) => i % 2 === 0 || i > run.equity.length - 200);
  const dd = (1 - eq / run.peak) * 100;
  if (run.status === 'running' && dd >= run.limits.haltDrawdownPct) {
    for (const p of [...run.positions]) closePart(run, p, 1, prices[p.coin] ?? p.entry, now, '账户回撤熔断');
    run.status = 'halted';
    run.haltReason = `从高点回撤 ${round(dd, 1)}%，达到 ${run.limits.haltDrawdownPct}% 熔断线，已全部平仓停跑`;
  }
  return eq;
}

function streakBlocked(run, now) {
  const s = run.limits.haltConsecutiveStops;
  if (!s) return null;
  const [n, minutes] = s;
  // consecutive = the last n closed trades were all stops, inside the window
  const last = run.trades.slice(-n);
  if (last.length < n || !last.every(t => t.why === '止损')) return null;
  if (now - last[0].closedAt > minutes * 60e3) return null;
  return `连续 ${n} 笔止损，${minutes >= 1440 ? Math.round(minutes / 1440) + ' 天' : minutes + ' 分钟'}内暂停开新仓`;
}

// The gate. Returns a log entry per action: what the model asked, what was filled, and why it changed.
export function applyDecision(run, decision, prices, now) {
  const L = run.limits, log = [];
  const acts = Array.isArray(decision?.actions) ? decision.actions.slice(0, 6) : [];
  for (const a of acts) {
    const e = { ask: a, result: 'rejected', notes: [] };
    log.push(e);
    const coin = String(a.coin || '').toUpperCase();
    const px = prices[coin];
    if (a.type === 'hold' || !a.type) { e.result = 'hold'; continue; }
    if (!L.coins.includes(coin) || !px) { e.notes.push(!L.coins.includes(coin) ? `${coin || '未写标的'} 不在模拟盘可交易范围（${L.coins.join('、')}）` : `${coin} 现在拿不到行情`); continue; }
    const pos = run.positions.find(p => p.coin === coin);

    if (a.type === 'close') {
      if (!pos) { e.notes.push('没有这个币的持仓'); continue; }
      const pct = Math.min(100, Math.max(1, +a.pct || 100));
      const r = closePart(run, pos, pct / 100, px, now, a.reason ? `模型平仓：${String(a.reason).slice(0, 60)}` : '模型平仓');
      e.result = 'filled'; e.fill = { pct, pnl: round(r) }; continue;
    }

    if (a.type === 'move_stop') {
      if (!pos) { e.notes.push('没有这个币的持仓'); continue; }
      const s = +a.stop;
      if (!(s > 0)) { e.notes.push('止损价无效'); continue; }
      if ((pos.side === 'long' && s >= px) || (pos.side === 'short' && s <= px)) { e.notes.push('止损价在现价另一侧，会立刻触发'); continue; }
      if ((pos.side === 'long' && s < pos.stop) || (pos.side === 'short' && s > pos.stop)) { e.notes.push('止损只能收紧，不能放宽（Donut 默认）'); continue; }
      pos.stop = s; e.result = 'filled'; e.fill = { stop: s }; continue;
    }

    if (a.type !== 'open') { e.notes.push(`不认识的动作 ${a.type}`); continue; }
    const side = a.side === 'short' ? 'short' : a.side === 'long' ? 'long' : null;
    if (!side) { e.notes.push('方向要写 long 或 short'); continue; }
    if (run.status !== 'running') { e.notes.push('已停跑，不再开仓'); continue; }
    const blocked = streakBlocked(run, now);
    if (blocked) { e.notes.push(blocked); continue; }
    if (pos && pos.side !== side) { e.notes.push('已有反向持仓，先平仓再反手'); continue; }
    if (pos && L.noAddAgainstPct) {
      const against = (px - pos.entry) / pos.entry * 100 * -dir(side);
      if (against > L.noAddAgainstPct) { e.notes.push(`价格已逆着持仓走 ${round(against, 1)}%，超过 ${L.noAddAgainstPct}% 不许加仓`); continue; }
    }

    const fee = feeOf(run, coin), slip = slipOf(run, coin), entry = fillPx(px, side, true, slip);
    let stop = +a.stop;
    if (!(stop > 0) || (side === 'long' ? stop >= entry : stop <= entry)) { e.notes.push('必须带止损，且止损在开仓价的亏损一侧'); continue; }
    let dist = Math.abs(entry - stop) / entry;
    if (L.maxStopDistPct && dist * 100 > L.maxStopDistPct) {
      dist = L.maxStopDistPct / 100; stop = entry * (1 - dir(side) * dist);
      e.notes.push(`止损距离收到 ${L.maxStopDistPct}% 以内`);
    }
    // the altcoin cap only applies to markets classed as alt; index and commodity markets use the main cap
    const mk = run.markets?.[coin] || {}, traderCap = mk.class === 'alt' && L.altTradeLev ? L.altTradeLev : L.maxTradeLev;
    const levCap = mk.maxLev ? Math.min(traderCap, mk.maxLev) : traderCap;
    let lev = Math.max(1, Math.min(+a.leverage || 1, levCap));
    if ((+a.leverage || 1) > levCap) e.notes.push(levCap < traderCap ? `杠杆 ${a.leverage} 倍截到 ${levCap} 倍（交易所对这个标的的上限）` : `杠杆 ${a.leverage} 倍截到 ${levCap} 倍`);
    const liqSafe = Math.floor(LIQ_BUFFER / dist);
    if (lev > liqSafe) {
      if (liqSafe < 1) { e.notes.push('止损太远，1 倍也会先爆仓'); continue; }
      lev = liqSafe; e.notes.push(`止损离爆仓价太近，杠杆降到 ${lev} 倍`);
    }

    const eq = equityOf(run, prices);
    let margin = eq * Math.min(100, Math.max(0, +a.margin_pct || 0)) / 100;
    if (L.slices) {
      const slice = eq / L.slices;
      if (margin > slice) { margin = slice; e.notes.push(`保证金截到一份（1/${L.slices}）`); }
    }
    let notional = margin * lev;
    if (L.riskPerTradePct) {
      const maxN = (eq * L.riskPerTradePct / 100) / (dist + 2 * fee + slip);
      if (notional > maxN) { notional = maxN; e.notes.push(`按单笔最多亏 ${L.riskPerTradePct}% 缩小仓位`); }
    }
    // leave room for this fill's own fee and slippage so the cap still holds after the fill
    const room = (L.maxAccountLev * eq - notionalOf(run, prices)) / (1 + L.maxAccountLev * (fee + slip));
    if (notional > room) { notional = Math.max(0, room); e.notes.push(`按账户杠杆上限 ${L.maxAccountLev} 倍缩小仓位`); }
    if (notional < MIN_NOTIONAL) { e.notes.push('缩完以后仓位太小，不开'); continue; }

    const size = notional / entry;
    run.cash -= notional * fee;
    const tps = (Array.isArray(a.take_profit) ? a.take_profit : []).slice(0, 4)
      .map(t => ({ price: +t.price, pct: Math.min(100, Math.max(1, +t.pct || 0)), done: false }))
      .filter(t => t.price > 0 && (side === 'long' ? t.price > entry : t.price < entry));
    if (pos) {
      const tot = pos.size + size;
      pos.entry = (pos.entry * pos.size + entry * size) / tot;
      // an add may tighten the stop but never loosen it: same rule as move_stop
      const keep = side === 'long' ? pos.stop > stop : pos.stop < stop;
      if (keep) { stop = pos.stop; e.notes.push('加仓不能放宽止损，沿用原来更紧的止损（Donut 默认）'); }
      pos.size = tot; pos.origSize = tot; pos.stop = stop; pos.lev = lev; pos.adds = (pos.adds || 0) + 1;
      if (tps.length) pos.tps = tps;
    } else {
      run.positions.push({ coin, side, size, origSize: size, entry, lev, stop, tps, openedAt: now,
        basis: a.basis === 'rule' ? 'rule' : 'model', reason: String(a.reason || '').slice(0, 200), ruleRef: String(a.rule_ref || '').slice(0, 120) });
    }
    e.result = 'filled';
    e.fill = { side, entry: round(entry, 4), size: round(size, 6), notional: round(notional), lev, stop: round(stop, 4), added: !!pos };
  }
  return log;
}
