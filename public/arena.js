(() => {
// RU7 Arena: pick a trader, read his style and agent, then compare how different models run that agent.
const PAPER_API = 'https://donut-kol-paper.ruqihu.workers.dev';
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const t = zh => zh;
const store = { get: k => { try { return localStorage.getItem(k) || ''; } catch { return ''; } }, set: (k, v) => { try { v ? localStorage.setItem(k, v) : localStorage.removeItem(k); } catch {} } };
const api = () => (store.get('arena-api') || PAPER_API).replace(/\/+$/, '');
const fmt = (n, d = 0) => n == null ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const signed = n => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toFixed(2) + '%';
const pct = n => n == null ? '—' : `<span class="${n > 0 ? 'up' : n < 0 ? 'dn' : ''}">${signed(n)}</span>`;
const p2 = x => String(x).padStart(2, '0');
const when = ms => { const d = new Date(ms); return `${d.getMonth() + 1}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`; };
const every = m => m < 60 ? `${m} 分钟` : m < 1440 ? `${m / 60} 小时` : `${m / 1440} 天`;
const MARKET = { BTC: 'BTC', NDX: '纳指', GOLD: '黄金' }, cn = c => esc(MARKET[c] || c);
const GROUPS = ['全部', '资金和风控', '情绪和持仓', '形态和突破', '回撤分档和定投', '事件驱动', '过滤和提醒', '交易记录画像'];
const S = { avatars: {}, traders: [], byId: {}, mode: 'off', cfg: { models: [] }, runs: [], details: new Map(), err: '', scope: store.get('arena-scope') === 'paper' ? 'paper' : 'backtest', sel: null, tab: 'style', focus: null, group: '全部', view: 'traders', feedModel: 'all', feedMore: false };

async function call(path, method = 'GET', body) {
  const ac = new AbortController(), tm = setTimeout(() => ac.abort(), method === 'POST' ? 150000 : 9000);
  let r;
  try { r = await fetch(api() + path, { signal: ac.signal, method, headers: { 'content-type': 'application/json', 'x-run-key': store.get('arena-key') }, body: body ? JSON.stringify(body) : undefined }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? '后端超时没回应' : '后端连不上'); }
  finally { clearTimeout(tm); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
  return j;
}
const modeOf = r => r.mode || 'paper';
async function connect() {
  S.details.clear();
  try { const [cfg, runs] = await Promise.all([call('/api/config'), call('/api/runs')]); Object.assign(S, { mode: 'live', cfg, runs, err: '' }); }
  catch (e) { Object.assign(S, { mode: 'off', runs: [], err: e.message }); }
}
function detail(id) { if (!S.details.has(id)) S.details.set(id, call('/api/runs/' + id)); return S.details.get(id); }
async function pump() {
  if (S.pumping || S.mode !== 'live' || !store.get('arena-key')) return;
  S.pumping = true;
  try { for (;;) { const bts = S.runs.filter(r => r.mode === 'backtest' && r.status === 'running'); if (!bts.length || document.hidden) break;
      for (const r of bts) await call(`/api/runs/${r.id}/advance?n=2`, 'POST');
      await connect(); render(); } }
  catch { /* the backend keeps advancing on its own schedule */ }
  finally { S.pumping = false; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) pump(); });
const mIndex = key => { const i = S.cfg.models.findIndex(m => m.key === key); return i < 0 ? 7 : i % 8; };
const mColor = key => `var(--s${mIndex(key) + 1})`;
// When a run was really started. Backtests carry createdAt = start of the replayed window, so read the clock from the id.
const born = r => { const t = parseInt(String(r.id).slice(0, 8), 36); return r.startedAt || (t > 15e11 && t < 4e12 ? t : r.createdAt); };
const abandoned = r => modeOf(r) === 'backtest' && r.status === 'stopped' && r.bt && r.bt.pct < 100;
// One run per model stands for that model: the newest one that was not stopped half-way. The others are kept as dashed extras.
function runsOf(id, scope = S.scope) {
  const rs = S.runs.filter(r => r.trader === id && modeOf(r) === scope).sort((a, b) => (abandoned(a) - abandoned(b)) || (born(b) - born(a))), seen = new Set();
  rs.forEach(r => { r.dup = seen.has(r.model); seen.add(r.model); });
  const many = new Set(rs.filter(r => r.dup).map(r => r.model)), used = new Set();
  rs.forEach(r => { let l = r.modelLabel;
    if (many.has(r.model)) { l += r.bt ? ` · 近 ${r.bt.days} 天${abandoned(r) ? '（中途停了）' : ''}` : ` · ${when(born(r)).split(' ')[0]}`; if (used.has(l)) l += ` · ${when(born(r))}`; }
    used.add(l); r.label = l; });
  return rs.sort((a, b) => (a.dup - b.dup) || (b.returnPct - a.returnPct));
}

const inl = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
function md(src) {
  src = String(src).replace(/^---\n[\s\S]*?\n---\n/, '');
  const L = src.split('\n'), o = []; let i = 0;
  while (i < L.length) {
    const l = L[i];
    if (/^```/.test(l)) { const b = []; i++; while (i < L.length && !/^```/.test(L[i])) b.push(L[i++]); i++; o.push('<pre><code>' + esc(b.join('\n')) + '</code></pre>'); continue; }
    const h = l.match(/^(#{1,4})\s+(.*)$/); if (h) { const n = Math.min(h[1].length + 1, 4); o.push(`<h${n}>${inl(h[2])}</h${n}>`); i++; continue; }
    if (/^\|/.test(l)) { const rows = []; while (i < L.length && /^\|/.test(L[i])) rows.push(L[i++]);
      const cells = r => r.replace(/^\||\|\s*$/g, '').split('|').map(c => c.trim());
      o.push('<div class="ar-tw"><table><thead><tr>' + cells(rows[0]).map(c => `<th>${inl(c)}</th>`).join('') + '</tr></thead><tbody>' + rows.slice(2).map(r => '<tr>' + cells(r).map(c => `<td>${inl(c)}</td>`).join('') + '</tr>').join('') + '</tbody></table></div>'); continue; }
    if (/^>\s?/.test(l)) { const q = []; while (i < L.length && /^>\s?/.test(L[i])) q.push(L[i++].replace(/^>\s?/, '')); o.push('<blockquote>' + q.map(x => x ? inl(x) : '<br>').join('<br>') + '</blockquote>'); continue; }
    if (/^\s*[-*]\s+/.test(l)) { const it = []; while (i < L.length && /^\s*[-*]\s+/.test(L[i])) it.push(L[i++].replace(/^\s*[-*]\s+/, '')); o.push('<ul>' + it.map(x => `<li>${inl(x)}</li>`).join('') + '</ul>'); continue; }
    if (/^\d+\.\s+/.test(l)) { const it = []; while (i < L.length && (/^\d+\.\s+/.test(L[i]) || /^\s{2,}[-*]\s+/.test(L[i]))) { const x = L[i++]; if (/^\d+\.\s+/.test(x)) it.push(inl(x.replace(/^\d+\.\s+/, ''))); else it[it.length - 1] += '<br>· ' + inl(x.replace(/^\s+[-*]\s+/, '')); } o.push('<ol>' + it.map(x => `<li>${x}</li>`).join('') + '</ol>'); continue; }
    if (!l.trim()) { i++; continue; }
    const p = []; while (i < L.length && L[i].trim() && !/^(#|\||>|```|\s*[-*]\s|\d+\.\s)/.test(L[i])) p.push(L[i++]); o.push('<p>' + inl(p.join(' ')) + '</p>');
  }
  return o.join('');
}


function niceStep(range) { const raw = range / 4, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p; return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p; }
function drawChart(box, series) {
  const svg = $('svg', box), tip = $('.ar-tip', box), W = box.clientWidth, H = box.clientHeight; if (!W) return;
  const ok = series.filter(s => s.pts.length >= 2);
  if (!ok.length) { svg.innerHTML = `<text x="20" y="40" font-size="13" fill="currentColor" opacity=".7">曲线要等第二个数据点（每 5 分钟记一次）</text>`; return; }
  const all = ok.flatMap(s => s.pts), t0 = Math.min(...all.map(p => p[0])), t1 = Math.max(...all.map(p => p[0]));
  let lo = Math.min(0, ...all.map(p => p[1])), hi = Math.max(0, ...all.map(p => p[1]));
  const step = niceStep((hi - lo) || 1); lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step; if (hi === lo) hi = lo + step;
  const tw = str => [...str].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e80 ? 12.5 : 7), 0);
  const direct = W >= 620 && ok.length <= 4, lab = e => `${signed(e.p[1])}  ${e.s.short}`, x0 = 58, x1 = W - (direct ? Math.max(...ok.map(s => tw(lab({ p: s.pts.at(-1), s })))) + 52 : 16), y0 = 18, y1 = H - 34;
  const X = v => x0 + (v - t0) / (t1 - t0 || 1) * (x1 - x0), Y = v => y1 - (v - lo) / (hi - lo) * (y1 - y0);
  let g = '';
  for (let v = lo; v <= hi + 1e-9; v += step) g += `<line x1="${x0}" x2="${x1}" y1="${Y(v)}" y2="${Y(v)}" stroke="${Math.abs(v) < 1e-9 ? 'var(--ink)' : 'var(--border)'}" stroke-width="${Math.abs(v) < 1e-9 ? 1.25 : 1}"/><text x="${x0 - 10}" y="${Y(v) + 4}" font-size="12" text-anchor="end" fill="var(--text2)" font-family="var(--mono)">${(v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(step < 1 ? 1 : 0)}%</text>`;
  const long = t1 - t0 > 36 * 3600e3;
  for (let i = 0; i <= 3; i++) { const tt = t0 + (t1 - t0) * i / 3; g += `<text x="${X(tt)}" y="${H - 8}" font-size="12" text-anchor="${i === 0 ? 'start' : i === 3 ? 'end' : 'middle'}" fill="var(--text2)" font-family="var(--mono)">${long ? when(tt).split(' ')[0] : when(tt).split(' ')[1]}</text>`; }
  ok.forEach(s => { g += `<polyline fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" opacity="${s.dim ? .14 : 1}" ${s.dash ? 'stroke-dasharray="5 5"' : ''} points="${s.pts.map(p => X(p[0]).toFixed(1) + ',' + Y(p[1]).toFixed(1)).join(' ')}"/>`; });
  // end markers + direct labels (pushed apart so they never collide)
  const ends = ok.map(s => ({ s, p: s.pts.at(-1) })).map(e => ({ ...e, y: Y(e.p[1]), ly: Y(e.p[1]) })).sort((a, b) => a.ly - b.ly);
  for (let i = 1; i < ends.length; i++) ends[i].ly = Math.max(ends[i].ly, ends[i - 1].ly + 30);
  const over = ends.length ? ends.at(-1).ly - (y1 - 8) : 0; if (over > 0) ends.forEach(e => e.ly -= over);
  for (let i = ends.length - 2; i >= 0; i--) ends[i].ly = Math.min(ends[i].ly, ends[i + 1].ly - 30);
  ends.forEach(e => { const ex = X(e.p[0]);
    g += `<circle cx="${ex}" cy="${e.y}" r="5" fill="${e.s.color}" style="stroke:var(--bg);stroke-width:2"/>`;
    if (direct) { const w = tw(lab(e)) + 22, bx = x1 + 22; g += `<line x1="${ex + 6}" x2="${bx}" y1="${e.y}" y2="${e.ly}" stroke="${e.s.color}" stroke-width="1"/><rect x="${bx}" y="${e.ly - 13}" width="${w}" height="26" rx="3" fill="var(--surface)" stroke="${e.s.color}" stroke-width="1"/><text x="${bx + 11}" y="${e.ly + 4.5}" font-size="12.5" fill="var(--text)" xml:space="preserve"><tspan font-weight="600">${signed(e.p[1])}</tspan>  ${esc(e.s.short)}</text>`; } });
  g += `<g class="hv" visibility="hidden"><line class="hl" y1="${y0}" y2="${y1}" stroke="var(--ink)" stroke-width="1"/>${ok.map(s => `<circle r="4.5" fill="${s.color}" style="stroke:var(--bg);stroke-width:2"/>`).join('')}</g><rect class="hit" x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" fill="transparent"/>`;
  svg.innerHTML = g;
  const hv = $('.hv', svg), hl = $('.hl', svg), dots = $$('circle', hv), hit = $('.hit', svg);
  const near = (pts, tt) => { let a = 0, b = pts.length - 1; while (b - a > 1) { const m = (a + b) >> 1; pts[m][0] < tt ? (a = m) : (b = m); } return Math.abs(pts[a][0] - tt) <= Math.abs(pts[b][0] - tt) ? pts[a] : pts[b]; };
  const move = ev => {
    const r = svg.getBoundingClientRect(), px = Math.min(x1, Math.max(x0, ev.clientX - r.left)), tt = t0 + (px - x0) / (x1 - x0) * (t1 - t0);
    const ref = near(ok[0].pts, tt), rows = ok.map(s => ({ s, p: near(s.pts, ref[0]) })), hx = X(ref[0]);
    hv.setAttribute('visibility', 'visible'); hl.setAttribute('x1', hx); hl.setAttribute('x2', hx);
    rows.forEach((o, i) => { dots[i].setAttribute('cx', X(o.p[0])); dots[i].setAttribute('cy', Y(o.p[1])); });
    tip.replaceChildren(); const th = document.createElement('div'); th.className = 't'; th.textContent = when(ref[0]); tip.append(th);
    rows.sort((a, b) => b.p[1] - a.p[1]).forEach(o => { const row = document.createElement('div'); row.className = 'r'; const k = document.createElement('span'); k.className = 'key' + (o.s.dash ? ' dash' : ''); k.style.borderColor = o.s.color; const b = document.createElement('b'); b.textContent = signed(o.p[1]); const n = document.createElement('span'); n.textContent = o.s.label; row.append(k, b, n); tip.append(row); });
    tip.hidden = false; const tw = tip.offsetWidth; tip.style.left = (hx + 14 + tw > W ? hx - tw - 14 : hx + 14) + 'px'; tip.style.top = (y0 + 6) + 'px';
  };
  hit.addEventListener('pointermove', move); hit.addEventListener('pointerdown', move);
  hit.addEventListener('pointerleave', () => { hv.setAttribute('visibility', 'hidden'); tip.hidden = true; });
}


const LIMIT_ROWS = [['maxAccountLev', '账户实际杠杆上限', v => v + ' 倍'], ['maxTradeLev', '单笔开仓杠杆上限', v => v + ' 倍'], ['altTradeLev', '山寨币单笔杠杆', v => v + ' 倍（现在的标的里没有山寨币，这条不生效）'], ['riskPerTradePct', '单笔打到止损最多亏', v => '账户的 ' + v + '%'], ['slices', '本金分份', v => v + ' 份，单笔保证金最多一份'], ['maxStopDistPct', '止损距离上限', v => '开仓价的 ' + v + '%'], ['noAddAgainstPct', '逆势后不许加仓', v => '逆着持仓走超过 ' + v + '%'], ['maxAdverseMovePct', '反向波动强制平仓', v => v + '%'], ['haltConsecutiveStops', '连续止损暂停', v => `连续 ${v[0]} 笔，${v[1] >= 1440 ? Math.round(v[1] / 1440) + ' 天' : v[1] + ' 分钟'}内`], ['haltDrawdownPct', '账户回撤熔断', v => `从高点回撤 ${v}%，全部平仓并停跑`], ['coins', '可交易', v => v.map(c => MARKET[c] || c).join('、') + '（Hyperliquid 永续）']];
const TABS = [['board', '对战榜', 'Leaderboard'], ['limits', '硬上限', 'Hard limits'], ['preset', '预设参数', 'Presets'], ['agent', 'Agent 设定', 'Agent spec'], ['skill', '规则出处', 'Sources']];
const who = r => `<span class="dot" style="background:${mColor(r.model)}"></span>`;

function actLine(l) {
  const a = l.ask || {}, f = l.fill || {}, side = a.side === 'short' ? '空' : '多';
  let tag = '', txt = '';
  if (a.type === 'open') {
    tag = (l.result === 'rejected' ? '<span class="ar-tag x">被风控拒绝</span>' : '') + (a.basis === 'rule' ? '<span class="ar-tag r" title="能在交易员的规则里找到依据">按规则</span>' : '<span class="ar-tag m" title="资料没讲到，模型自己补的判断">模型判断</span>');
    txt = l.result === 'filled' ? `<b>${f.added ? '加' : '开'} ${cn(a.coin)} ${side}</b> · ${f.lev} 倍 · 名义 ${fmt(f.notional)} U · 开仓价 ${fmt(f.entry, 2)} · 止损 ${fmt(f.stop, 2)}`
      : `<b>想开 ${cn(a.coin)} ${side}</b> · ${esc(a.leverage)} 倍 · 保证金 ${esc(a.margin_pct)}% · 止损 ${esc(a.stop)}`;
    if (l.result === 'filled' && (+a.leverage !== f.lev)) txt += `（原想 ${esc(a.leverage)} 倍）`;
  } else if (a.type === 'close') { tag = l.result === 'rejected' ? '<span class="ar-tag x">没执行</span>' : ''; txt = `<b>平 ${cn(a.coin)} ${f.pct || a.pct || 100}%</b>` + (f.pnl != null ? ` · 盈亏 ${f.pnl > 0 ? '+' : f.pnl < 0 ? '−' : ''}${fmt(Math.abs(f.pnl), 2)} U` : ''); }
  else if (a.type === 'move_stop') { tag = l.result === 'rejected' ? '<span class="ar-tag x">被风控拒绝</span>' : ''; txt = `<b>${cn(a.coin)} 止损移到 ${esc(a.stop)}</b>`; }
  else txt = esc(a.type || '');
  return `<div class="act"><div class="ln">${txt} ${tag}</div>${a.reason ? `<div class="why">理由：${esc(a.reason)}</div>` : ''}${a.rule_ref ? `<div class="why">依据：${esc(a.rule_ref)}</div>` : ''}${l.notes?.length ? `<div class="why">风控：${l.notes.map(esc).join('；')}</div>` : ''}</div>`;
}
function feedItems(pairs) {
  const out = [];
  for (const { run, d } of pairs) { let hold = null;
    for (const x of d.decisions) {
      const acts = x.log.filter(l => l.result !== 'hold');
      if (x.kind === 'model' && !acts.length) { if (hold) { hold.n++; hold.at = x.at; hold.view = x.view; } else out.push(hold = { type: 'hold', run, n: 1, at: x.at, view: x.view }); continue; }
      hold = null; out.push({ type: x.kind, run, at: x.at, view: x.view, log: acts });
    } }
  return out.sort((a, b) => b.at - a.at);
}
function feedHtml(items) {
  const shown = S.feedMore ? items : items.slice(0, 30);
  return (shown.map(x => {
    const head = (label, tag = '') => `<div class="ar-msg-h">${who(x.run)}<b>${esc(x.run.label)}</b><span class="at">${when(x.at)}</span>${label}${tag}</div>`;
    if (x.type === 'hold') return `<div class="ar-msg quiet">${head(`<span class="ar-tag">${x.n > 1 ? `连续 ${x.n} 次观望` : '观望'}</span>`)}<div class="say">${esc(x.view)}</div></div>`;
    if (x.type === 'engine') return `<div class="ar-msg">${head('<span class="ar-tag">风控引擎</span>')}<div class="say">${esc(x.view)}</div></div>`;
    if (x.type === 'error') return `<div class="ar-msg quiet">${head('<span class="ar-tag x">这次没成功</span>')}<div class="say">${esc(x.view)}</div></div>`;
    return `<div class="ar-msg">${head('')}<div class="say">${esc(x.view)}</div>${x.log.map(actLine).join('')}</div>`;
  }).join('') || `<p class="ar-empty">还没有发言。</p>`) + (items.length > shown.length ? `<div class="ar-msg"><button class="ar-btn sm" type="button" data-act="feed-more">再显示 ${items.length - shown.length} 条</button></div>` : '');
}


/* ── views ─────────────────────────────────────────────── */
function renderTop() {
  $('#st').innerHTML = S.mode === 'live' ? '<span class="d"></span>模拟盘已连接' : S.mode === 'loading' ? '<span class="d p"></span>正在连接…' : `<span class="d p"></span>后端没连上${S.err ? '：' + esc(S.err) : ''}`;
  $$('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === S.view));
}
/* avatars: a real picture when public/avatars/ has one for this trader, otherwise a drawn letter tile */
const PAL = [['#7EEEE6', '#338ced'], ['#F5A0B4', '#F06080'], ['#b9aefc', '#6a8dff'], ['#fcd34d', '#f97316'], ['#86efac', '#00a888'], ['#F5A0B4', '#b9aefc'], ['#7EEEE6', '#86efac'], ['#fdba74', '#F06080']];
const hash = t => { let h = 0; for (const c of t) h = (h * 31 + c.codePointAt(0)) >>> 0; return h; };
const initials = name => { const zh = name.match(/[一-鿿]/); return zh ? zh[0] : name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2); };
function avatar(d, size) {
  if (S.avatars[d.id]) return `<img class="av" style="--s:${size}px" src="avatars/${esc(S.avatars[d.id])}" alt="" loading="lazy">`;
  const c = PAL[hash(d.id) % PAL.length];
  return `<span class="av gen" style="--s:${size}px;--a:${c[0]};--b:${c[1]}" aria-hidden="true">${esc(initials(d.name))}</span>`;
}
const xHandle = d => /^@[A-Za-z0-9_]+$/.test(d.handle) ? d.handle : '';
function renderRail() {
  const list = S.traders.filter(d => S.group === '全部' || d.group === S.group);
  $('#groups').innerHTML = GROUPS.map(g => `<button class="tb2" type="button" data-group="${g}" aria-pressed="${g === S.group}">${g}</button>`).join('');
  $('#railHint').textContent = `${list.length} 位`;
  $('#rail').innerHTML = list.map(d => { const rs = runsOf(d.id).filter(r => !r.dup), b = rs[0];
    return `<button class="tc${d.id === S.sel ? ' on' : ''}" type="button" role="tab" aria-selected="${d.id === S.sel}" data-id="${esc(d.id)}"><span class="tc-top">${avatar(d, 40)}<span class="tc-n"><b>${esc(d.name)}</b><i>${esc(xHandle(d) || d.group)}</i></span></span><span class="tc-one">${esc(d.one)}</span><span class="f">${rs.length ? rs.slice(0, 5).map(r => `<span class="dot" style="background:${mColor(r.model)}" title="${esc(r.modelLabel)}"></span>`).join('') + `<span>${rs.length} 个模型</span><em>${pct(b.returnPct)}</em>` : '<span>还没有模型跑过</span>'}</span></button>`; }).join('');
  $('#rail .tc.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
const section = (mdText, title) => { const m = String(mdText).match(new RegExp('\\n## ' + title + '\\n([\\s\\S]*?)(?=\\n## |$)')); return m ? m[1].trim() : ''; };
const TABS2 = [['style', '风格'], ['limits', '硬上限'], ['preset', '预设参数'], ['agent', 'Agent 设定'], ['skill', '规则出处']];
function renderTrader() {
  const d = S.byId[S.sel], L = d.limits, bt = runsOf(d.id, 'backtest'), pp = runsOf(d.id, 'paper'), cur = runsOf(d.id).filter(r => !r.dup), best = cur[0], x = xHandle(d);
  const running = [...bt, ...pp].filter(r => r.status === 'running').length;
  const notes = (d.agent.split('\n## ')[0].match(/^> .*$/gm) || []).map(v => v.slice(2)).join('\n\n');
  const body = S.tab === 'style' ? `<div class="md">${md('## 一句话风格\n' + section(d.agent, '一句话风格') + '\n\n## 这个 agent 做什么\n' + section(d.agent, '你是谁') + (section(d.agent, '做不了的') ? '\n\n## 它做不了的\n' + section(d.agent, '做不了的') : '') + (notes ? '\n\n## 材料说明\n' + notes : ''))}</div>`
    : S.tab === 'limits' ? `<div class="md"><p>这些上限由代码强制执行，模型改不了；模型只能在上限以内选杠杆、仓位和止损。标的只有 BTC、纳指、黄金。</p><table><thead><tr><th>硬上限</th><th>数值</th><th>来源</th></tr></thead><tbody>${LIMIT_ROWS.filter(r => L[r[0]] != null).map(r => `<tr><td>${r[1]}</td><td>${esc(r[2](L[r[0]]))}</td><td>${esc(L.src[r[0]] || '')}</td></tr>`).join('')}</tbody></table></div>`
    : `<div class="md">${md(S.tab === 'preset' ? (d.preset || '这位交易员还没有预设参数。') : d[S.tab])}</div>`;
  const tile = (k, v, u = '') => `<div class="tile"><span>${k}</span><b class="num">${v}<small>${u}</small></b></div>`;
  $('#trader').innerHTML = `<div class="hero">${avatar(d, 76)}
      <div class="hero-m"><div class="th-name">${esc(d.name)}${x ? `<a class="hd" href="https://x.com/${esc(x.slice(1))}" target="_blank" rel="noopener">${esc(x)} ↗</a>` : `<span class="hd">${esc(d.handle)}</span>`}</div>
        <div class="th-one">${esc(d.one)}</div>
        <div class="tags"><span class="tag">${esc(d.group)}</span><span class="tag">杠杆：${esc(d.lev)}</span><span class="tag">可自动化：${esc(d.auto)}</span><span class="tag">材料：${esc(d.thick)}</span></div></div>
      <div class="hero-a"><button class="tb2 pri" type="button" data-act="start">让模型跑一场</button><button class="tb2" type="button" data-act="copy">复制 agent 提示词</button></div></div>
    <div class="g3">
    <div class="cd"><div class="cd-h"><span class="t">他的风格和 agent</span><span class="sp"></span><div class="seg">${TABS2.map(v => `<button class="tb2" type="button" data-tab="${v[0]}" aria-pressed="${v[0] === S.tab}">${v[1]}</button>`).join('')}</div></div><div class="cd-b pad tall">${body}</div></div>
    <div class="cd"><div class="cd-h"><span class="t">Agent 情况</span><span class="cnt">上限由代码强制执行</span></div><div class="cd-b pad">
      <div class="tiles">${tile('账户杠杆上限', L.maxAccountLev, ' 倍')}${tile('单笔杠杆上限', L.maxTradeLev, ' 倍')}${tile('单笔最多亏', L.riskPerTradePct ? L.riskPerTradePct : L.slices ? '1/' + L.slices : '—', L.riskPerTradePct ? '% 账户' : L.slices ? ' 本金' : '')}${tile('回撤熔断', L.haltDrawdownPct, '%')}</div>
      <dl class="kv"><dt>可交易</dt><dd>${L.coins.map(c => MARKET[c] || c).join('、')}</dd>
      <dt>跑过的场次</dt><dd>回测 ${bt.length} 场，模拟盘 ${pp.length} 场${running ? `，${running} 场在跑` : ''}</dd>
      <dt>目前最好的模型</dt><dd>${best ? `<span style="display:inline-flex;gap:6px;align-items:center"><span class="dot" style="background:${mColor(best.model)}"></span>${esc(best.modelLabel)} ${pct(best.returnPct)}</span>` : '还没有场次'}</dd></dl></div></div></div>`;
}
function spark(pts, color) {
  if (pts.length < 2) return '';
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = xs[0], x1 = xs[xs.length - 1] || x0 + 1, lo = Math.min(0, ...ys), hi = Math.max(0, ...ys), sp = (hi - lo) || 1;
  const X = v => ((v - x0) / ((x1 - x0) || 1) * 200).toFixed(1), Y = v => (38 - (v - lo) / sp * 36).toFixed(1), line = pts.map((p, i) => (i ? 'L' : 'M') + X(p[0]) + ' ' + Y(p[1])).join('');
  return `<path d="${line}L200 ${Y(0)}L0 ${Y(0)}Z" fill="${color}" opacity=".12"/><line x1="0" x2="200" y1="${Y(0)}" y2="${Y(0)}" stroke="var(--border2)" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;
}
async function renderPerf() {
  const d = S.byId[S.sel], rs = runsOf(d.id), el = $('#perf'), live = S.mode === 'live';
  if (S.focus && !rs.some(r => r.id === S.focus)) S.focus = null;
  const status = r => r.mode === 'backtest' ? (r.status === 'running' ? `回测中 ${r.bt.pct}%` : r.status === 'done' ? '回测完' : '已停') : r.status === 'running' ? '在跑' : '已停';
  const head = `<div class="sh big">不同模型跑「${esc(d.name)}」<span class="hint">同一套规则和硬上限，只换模型。点一张卡只看那个模型。</span><span class="sp"></span>${[['backtest', '回测'], ['paper', '实时模拟盘']].map(v => `<button class="tb2" type="button" data-scope="${v[0]}" aria-pressed="${S.scope === v[0]}">${v[1]} ${runsOf(d.id, v[0]).length}</button>`).join('')}</div>`;
  runsOf(d.id);
  const cards = rs.length ? `<div class="mcs${rs.length < 3 ? ' few' : ''}">${rs.map((r, i) => `<div class="mc${S.focus === r.id ? ' on' : ''}${S.focus && S.focus !== r.id ? ' dim' : ''}${r.dup ? ' old' : ''}" role="button" tabindex="0" aria-pressed="${S.focus === r.id}" data-focus="${esc(r.id)}" style="--c:${mColor(r.model)}">
      <div class="mc-h">${r.dup ? '<span class="rk">·</span>' : `<span class="rk${i < 3 ? ' r' + (i + 1) : ''}">${i + 1}</span>`}<span class="dot" style="background:var(--c)"></span><b>${esc(r.label)}</b></div>
      <div class="mc-v num">${pct(r.returnPct)}</div>
      <svg class="spark" data-spark="${esc(r.id)}" viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true"></svg>
      <div class="mc-s"><span>最大回撤<b class="num">${fmt(r.maxDrawdownPct, 1)}%</b></span><span>胜率<b class="num">${r.winRatePct == null ? '—' : r.winRatePct + '%'}</b></span><span>已平<b class="num">${r.trades}</b></span></div>
      <div class="mc-x">自己判断开的仓 ${r.opensModelBasis}/${r.opensAsked} · 被风控改 ${r.opensTrimmed} 拒 ${r.opensRejected}</div>
      <div class="mc-f"><span class="pill${r.status === 'running' ? ' run' : ''}">${status(r)}</span>${r.mode === 'backtest' ? `<span>近 ${r.bt.days} 天 · 每 ${every(r.intervalMin)}</span>` : `<span>每 ${every(r.intervalMin)}</span>`}<span class="sp"></span>${live && r.status === 'running' ? `<button class="tb2" type="button" data-act="stop" data-id="${esc(r.id)}">停止</button>` : ''}</div></div>`).join('')}</div>`
    : S.mode === 'loading' ? '<div class="cd"><div class="nothing"><b>正在读取各模型的场次…</b><span>第一次连接后端要几秒。</span></div></div>'
    : `<div class="cd"><div class="nothing"><b>${S.mode === 'live' ? `还没有模型用${S.scope === 'backtest' ? '回测' : '实时模拟盘'}跑过「${esc(d.name)}」` : '后端没连上，看不到场次'}</b><span>${S.mode === 'live' ? '选几个模型，用同一套规则各跑一场，结果会排在这里。' : esc(S.err)}</span><button class="tb2 pri" type="button" data-act="${S.mode === 'live' ? 'start' : 'settings'}">${S.mode === 'live' ? '让模型跑一场' : '检查设置'}</button></div></div>`;
  const src = `<p class="src">${S.scope === 'backtest' ? 'Hyperliquid 历史 K 线回放，45 天以内按 15 分钟线检查止损，更长的按 1 小时线，没算资金费。是回测，不是实盘；回测的时间段越早，模型越可能在训练时见过当时的行情。' : 'Hyperliquid 公开行情，模拟成交，不是实盘。'}方向和时机多数是模型自己判断的，不代表交易员本人的观点。${S.mode === 'live' ? ' <a href="#" data-act="refresh">刷新</a>' : ''}</p>`;
  if (!rs.length) { el.innerHTML = head + cards + src; return; }
  el.innerHTML = head + cards + `<div class="cd"><div class="cd-h"><span class="t">收益曲线</span><span class="sp"></span><div class="ar-legend">${rs.map(r => `<span><i class="key${r.dup ? ' dash' : ''}" style="border-color:${mColor(r.model)}"></i>${esc(r.label)}</span>`).join('')}</div></div><div class="ar-chart" id="chart"><svg role="img" aria-label="各模型收益曲线，数值见上方卡片"></svg><div class="ar-tip" hidden></div></div></div>
    <div class="g2"><div class="cd"><div class="cd-h"><span class="t">模型发言</span><span class="cnt" id="feedCnt"></span></div><div class="cd-b tall" id="feed"><p class="empty">正在读取…</p></div></div>
    <div><div class="cd"><div class="cd-h"><span class="t">当前持仓</span></div><div class="cd-b" id="pos"></div></div><div class="cd"><div class="cd-h"><span class="t">最近平仓</span></div><div class="cd-b" id="trades"></div></div></div></div>` + src;
  let pairs; const sel = S.sel, scope = S.scope;
  try { pairs = (await Promise.all(rs.map(r => detail(r.id)))).map((v, i) => ({ run: rs[i], d: v })); }
  catch (e) { $('#feed').innerHTML = `<p class="empty">场次详情没读出来：${esc(e.message)}</p>`; return; }
  if (sel !== S.sel || scope !== S.scope || !$('#chart')) return;
  const thin = (pts, cap = 400) => { const n = Math.ceil(pts.length / cap); return n > 1 ? pts.filter((_, i) => i % n === 0 || i === pts.length - 1) : pts; };
  const series = pairs.map(({ run, d: v }) => ({ id: run.id, label: run.label, short: run.label.length > 16 ? run.label.slice(0, 15) + '…' : run.label, color: mColor(run.model), dash: run.dup, dim: S.focus && S.focus !== run.id, pts: thin(v.equity).map(p => [p[0], (p[1] / run.capital - 1) * 100]) }));
  for (const sr of series) { const g = $(`[data-spark="${sr.id}"]`); if (g) g.innerHTML = spark(thin(sr.pts, 80), sr.color); }
  const box = $('#chart'); drawChart(box, series);
  if (S.ro) S.ro.disconnect(); S.ro = new ResizeObserver(() => drawChart(box, series)); S.ro.observe(box);
  const fp = pairs.filter(p => !S.focus || p.run.id === S.focus), items = feedItems(fp);
  $('#feedCnt').textContent = S.focus ? fp[0].run.label : '全部模型';
  S.paintFeed = () => { $('#feed').innerHTML = feedHtml(items); }; S.paintFeed();
  const pos = fp.flatMap(({ run, d: v }) => v.positions.map(p => ({ run, p })));
  $('#pos').innerHTML = pos.length ? `<table><thead><tr><th>模型</th><th>仓位</th><th class="r">开仓价</th><th class="r">止损</th><th>依据</th></tr></thead><tbody>${pos.map(({ run, p }) => `<tr><td><div class="w">${who(run)}${esc(run.modelLabel)}</div></td><td>${cn(p.coin)} <span class="${p.side === 'short' ? 'dn' : 'up'}">${p.side === 'short' ? '空' : '多'}</span> · ${p.lev} 倍</td><td class="r">${fmt(p.entry, 2)}</td><td class="r">${fmt(p.stop, 2)}</td><td>${p.basis === 'rule' ? '按规则' : '模型判断'}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">现在空仓。</p>';
  const tr = fp.flatMap(({ run, d: v }) => v.trades.map(q => ({ run, q }))).sort((a, b) => b.q.closedAt - a.q.closedAt).slice(0, 12);
  $('#trades').innerHTML = tr.length ? `<table><thead><tr><th>时间</th><th>模型</th><th>仓位</th><th class="r">盈亏 U</th><th>原因</th></tr></thead><tbody>${tr.map(({ run, q }) => `<tr><td>${when(q.closedAt)}</td><td><div class="w">${who(run)}${esc(run.modelLabel)}</div></td><td>${cn(q.coin)} ${q.side === 'short' ? '空' : '多'}</td><td class="r ${q.pnl >= 0 ? 'up' : 'dn'}">${q.pnl > 0 ? '+' : q.pnl < 0 ? '−' : ''}${fmt(Math.abs(q.pnl), 2)}</td><td>${esc(q.why)}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">还没有平仓记录。</p>';
}
function renderBoard() {
  S.traders.forEach(d => runsOf(d.id));
  const rs = S.runs.filter(r => modeOf(r) === S.scope && !r.dup).sort((a, b) => b.returnPct - a.returnPct);
  $('#board').innerHTML = `<div class="sh">总榜<span class="hint">所有「交易员 × 模型」按收益排。窗口和间隔不同的场次放在一起只能粗看。</span><span class="sp"></span>${[['backtest', '回测'], ['paper', '实时模拟盘']].map(x => `<button class="tb2" type="button" data-scope="${x[0]}" aria-pressed="${S.scope === x[0]}">${x[1]}</button>`).join('')}</div>
    <div class="cd"><div class="cd-b"><table><thead><tr><th>#</th><th>交易员</th><th>模型</th><th class="r">收益</th><th class="r">最大回撤</th><th class="r opt">已平</th><th>状态</th></tr></thead><tbody>${rs.length ? rs.map((r, i) => `<tr class="pick" data-go="${esc(r.trader)}"><td><span class="rk${i < 3 ? ' r' + (i + 1) : ''}">${i + 1}</span></td><td><div class="w">${S.byId[r.trader] ? avatar(S.byId[r.trader], 22) : ''}<b style="color:var(--white)">${esc(r.traderName)}</b></div></td><td><div class="w"><span class="dot" style="background:${mColor(r.model)}"></span>${esc(r.modelLabel)}${r.bt ? ` · 近 ${r.bt.days} 天` : ''}</div></td><td class="r big">${pct(r.returnPct)}</td><td class="r">${fmt(r.maxDrawdownPct, 1)}%</td><td class="r opt">${r.trades}</td><td>${r.status === 'running' ? (r.mode === 'backtest' ? `回测中 ${r.bt.pct}%` : '在跑') : r.status === 'done' ? '回测完' : '已停'}</td></tr>`).join('') : '<tr><td></td><td colspan="6" class="empty">还没有场次。到「交易员」里选一位，让模型跑一场。</td></tr>'}</tbody></table></div></div>`;
}
// A trader with nothing in the current view but something in the other one: show the one that has results.
function fitScope() { const has = m => S.runs.some(r => r.trader === S.sel && modeOf(r) === m), other = S.scope === 'backtest' ? 'paper' : 'backtest'; if (S.sel && !has(S.scope) && has(other)) S.scope = other; }
function render() {
  renderTop(); pump();
  $('#viewTraders').hidden = S.view !== 'traders'; $('#board').hidden = S.view !== 'board';
  if (S.view === 'board') return renderBoard();
  renderRail(); renderTrader(); renderPerf();
}
function select(id, push = true) { if (!S.byId[id]) return; if (S.sel !== id) { S.focus = null; S.feedMore = false; } const changed = S.sel !== id; S.sel = id; S.view = 'traders'; fitScope(); if (push && location.hash.slice(1) !== id) history.replaceState(null, '', '#' + id); render(); if (changed) for (const el of [$('#trader'), $('#perf')]) { el.classList.remove('enter'); void el.offsetWidth; el.classList.add('enter'); } }

/* ── dialogs ───────────────────────────────────────────── */
function openStart() {
  if (S.mode === 'loading') return;
  if (S.mode !== 'live') return openSettings(`后端没连上${S.err ? '：' + S.err : ''}`);
  const f = $('#fStart');
  $('#fTrader').innerHTML = S.traders.map(d => `<option value="${esc(d.id)}"${d.id === S.sel ? ' selected' : ''}>${esc(d.name)}</option>`).join('');
  $('#fModels').querySelectorAll('label').forEach(x => x.remove());
  $('#fModels').insertAdjacentHTML('beforeend', S.cfg.models.map(m => `<label><input type="checkbox" name="model" value="${esc(m.key)}" ${m.ready ? 'checked' : 'disabled'}><span class="dot" style="background:${mColor(m.key)}"></span>${esc(m.label)}${m.ready ? '' : '（暂时用不了）'}</label>`).join(''));
  f.key.value = store.get('arena-key'); f.mode.value = S.scope; if (S.scope === 'backtest') f.intervalMin.value = '240'; syncStart();
  const m = $('#fMsg'); m.className = 'msg'; m.textContent = ''; $('#fGo').disabled = false; $('#dlgStart').showModal();
}
function syncStart() { const f = $('#fStart'), bt = f.mode.value === 'backtest'; $('#fDaysWrap').hidden = !bt;
  // backtests decide at most once an hour (the backend enforces it), so the 15-minute choice is greyed out instead of being switched silently
  $$('option', f.intervalMin).forEach(o => { if (+o.value < 60) { o.disabled = bt; o.textContent = bt ? '15 分钟（回测最短 1 小时）' : '15 分钟'; } });
  if (bt && +f.intervalMin.value < 60) f.intervalMin.value = '240';
  $('#fEst').textContent = bt ? `每个模型大约调用 ${Math.ceil(+f.days.value * 1440 / +f.intervalMin.value)} 次。调用越多，跑得越久、花得越多。页面开着时会自动往前推。` : '从现在开始实时跑，每 5 分钟记一个点，曲线要等几分钟才出来。'; }
$('#fStart').addEventListener('change', ev => { if (ev.target.name === 'mode' && ev.target.value === 'backtest') ev.currentTarget.intervalMin.value = '240'; syncStart(); });
$('#fStart').addEventListener('submit', async ev => {
  ev.preventDefault();
  const f = ev.target, id = f.trader.value, picks = $$('input[name=model]:checked', f).map(x => x.value), msg = $('#fMsg'), go = $('#fGo');
  if (!picks.length) { msg.className = 'msg bad'; msg.textContent = '至少选一个模型。'; return; }
  if (!f.key.value) { msg.className = 'msg bad'; msg.textContent = '先填口令。'; return; }
  store.set('arena-key', f.key.value); go.disabled = true; msg.className = 'msg'; const failed = [];
  for (const [i, key] of picks.entries()) {
    const label = S.cfg.models.find(m => m.key === key).label; msg.textContent = `正在准备 ${label}（${i + 1}/${picks.length}）…`;
    try { await call('/api/runs', 'POST', { trader: id, model: key, capital: +f.capital.value, intervalMin: +f.intervalMin.value, mode: f.mode.value, days: +f.days.value }); } catch (e) { failed.push(`${label}：${e.message}`); }
  }
  S.scope = f.mode.value; store.set('arena-scope', S.scope); await connect(); go.disabled = false;
  if (failed.length) { msg.className = 'msg bad'; msg.textContent = '没开成：' + failed.join('；'); render(); } else { $('#dlgStart').close(); select(id); }
});
function openSettings(why) { const f = $('#fSet'); f.api.value = api(); f.key.value = store.get('arena-key'); const m = $('#fSetMsg'); m.className = 'msg'; m.textContent = why || ''; $('#dlgSet').showModal(); }
$('#fSet').addEventListener('submit', async ev => { ev.preventDefault(); const f = ev.target, m = $('#fSetMsg'); store.set('arena-api', f.api.value.trim() === PAPER_API ? '' : f.api.value.trim()); store.set('arena-key', f.key.value); m.className = 'msg'; m.textContent = '正在连接…'; await connect(); render(); if (S.mode === 'live') $('#dlgSet').close(); else { m.className = 'msg bad'; m.textContent = `没连上：${S.err}`; } });

/* ── events ────────────────────────────────────────────── */
document.addEventListener('click', async ev => {
  const q = s => ev.target.closest(s); let b;
  if ((b = q('[data-close]'))) return b.closest('dialog').close();
  if ((b = q('.tc'))) return select(b.dataset.id);
  if ((b = q('[data-group]'))) { S.group = b.dataset.group; return renderRail(); }
  if ((b = q('[data-rail]'))) return $('#rail').scrollBy({ left: +b.dataset.rail * $('#rail').clientWidth * 0.8, behavior: 'smooth' });
  if ((b = q('[data-tab]'))) { S.tab = b.dataset.tab; return renderTrader(); }
  if ((b = q('[data-view]'))) { S.view = b.dataset.view; return render(); }
  if ((b = q('[data-scope]'))) { S.scope = b.dataset.scope; store.set('arena-scope', S.scope); S.focus = null; return render(); }
  if ((b = q('[data-go]'))) return select(b.dataset.go);
  if ((b = q('[data-act]'))) { const act = b.dataset.act; if (b.tagName === 'A') ev.preventDefault();
    if (act === 'start') openStart();
    else if (act === 'settings') openSettings();
    else if (act === 'theme') { const r = document.documentElement; r.dataset.theme = r.dataset.theme === 'dark' ? 'light' : 'dark'; store.set('arena-theme', r.dataset.theme); render(); }
    else if (act === 'refresh') { await connect(); render(); }
    else if (act === 'feed-more') { S.feedMore = true; S.paintFeed?.(); }
    else if (act === 'copy') navigator.clipboard.writeText(S.byId[S.sel].agent).then(() => { b.textContent = '已复制'; }, () => { b.textContent = '复制失败'; });
    else if (act === 'stop') { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = '再点一次：平仓并停止'; setTimeout(() => { if (b.isConnected) { delete b.dataset.sure; b.textContent = '停止'; } }, 4000); return; }
      b.disabled = true; try { await call(`/api/runs/${b.dataset.id}/stop`, 'POST'); await connect(); render(); } catch (e) { b.disabled = false; b.textContent = '没停成：' + e.message; } }
    return; }
  if ((b = q('[data-focus]'))) { S.focus = S.focus === b.dataset.focus ? null : b.dataset.focus; S.feedMore = false; return renderPerf(); }
});
$('#rail').addEventListener('keydown', ev => { if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return; const cs = $$('#rail .tc'), i = cs.findIndex(c => c.dataset.id === S.sel), n = cs[i + (ev.key === 'ArrowRight' ? 1 : -1)]; if (n) { ev.preventDefault(); select(n.dataset.id); $(`#rail .tc[data-id="${n.dataset.id}"]`)?.focus(); } });
window.addEventListener('hashchange', () => select(decodeURIComponent(location.hash.slice(1)), false));
document.documentElement.dataset.theme = store.get('arena-theme') === 'light' ? 'light' : 'dark';
document.addEventListener('keydown', ev => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('[role=button][data-focus]')) { ev.preventDefault(); ev.target.click(); } });
fetch('traders.json').then(r => r.json()).then(async j => {
  S.avatars = await fetch('avatars.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));
  S.traders = j; j.forEach(d => { S.byId[d.id] = d; });
  const asked = decodeURIComponent(location.hash.slice(1));
  S.mode = 'loading'; select(S.byId[asked] ? asked : j[0].id, false);   // show the traders at once, results follow
  await connect();
  fitScope(); render();
}).catch(() => { $('#trader').innerHTML = '<p class="empty">交易员数据没加载出来，刷新一下再试。</p>'; });
})();
