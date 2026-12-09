// Local demo with FAKE prices and FAKE model replies, for checking the page without any keys.
// Run: npm run demo   → http://localhost:8788   (run key: demo)
// Or:  npm run demo -- --export ../site/demo.json   → static demo data for the page
// Model names are neutral on purpose: random numbers must not sit next to a real model's name.
import http from 'node:http';
import fs from 'node:fs';
import worker, { tickRun } from '../src/index.js';

let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const SYM = { BTC: 'BTC', NDX: 'xyz:XYZ100', GOLD: 'xyz:GOLD' }; // same symbols as src/markets.json
const px = { BTC: 100000, 'xyz:XYZ100': 25000, 'xyz:GOLD': 4000 }, kv = new Map();
let clock = Date.UTC(2026, 11, 1), spike = { h: 1.002, l: 0.998 };
const styles = { // three scripted "personalities"
  'demo-a': { lev: 2, margin: 15, stop: 0.02, tp: 0.04, every: 3, bias: s => s },
  'demo-b': { lev: 8, margin: 40, stop: 0.012, tp: 0.03, every: 1, bias: s => s },
  'demo-c': { lev: 4, margin: 25, stop: 0.03, tp: 0.05, every: 2, bias: s => -s },
};
let n = 0;
const env = {
  RUN_KEY: 'demo', OPENROUTER_API_KEY: 'fake', ALLOWED_ORIGIN: '*',
  MODELS: JSON.stringify([{ key: 'demo-a', label: '演示模型 A', openrouter: 'fake/demo-a' }, { key: 'demo-b', label: '演示模型 B', openrouter: 'fake/demo-b' }, { key: 'demo-c', label: '演示模型 C', openrouter: 'fake/demo-c' }]),
  RUNS: { get: async k => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v) },
};
const fakeFetch = async (url, init) => {
  const b = JSON.parse(init.body);
  if (String(url).includes('hyperliquid')) {
    if (b.type === 'metaAndAssetCtxs') { const u = Object.keys(px).filter(n => (b.dex ? n.startsWith(b.dex + ':') : !n.includes(':'))); return Response.json([{ universe: u.map(name => ({ name, maxLeverage: name === 'BTC' ? 40 : 20 })) }, u.map(c => ({ markPx: String(px[c]), midPx: String(px[c]), prevDayPx: String(px[c] * 0.99), funding: '0.0000125', openInterest: '1000', premium: '0', dayNtlVlm: '1e9' }))]); }
    const { coin, interval, startTime, endTime } = b.req, step = { '1d': 864e5, '4h': 144e5, '1h': 36e5, '15m': 9e5, '5m': 3e5 }[interval], out = [];
    for (let t = Math.ceil(startTime / step) * step; t <= endTime; t += step) out.push({ t, o: String(px[coin]), h: String(px[coin] * spike.h), l: String(px[coin] * spike.l), c: String(px[coin]), v: '1' });
    return Response.json(out);
  }
  const st = styles[b.model.split('/')[1]], acct = JSON.parse(b.messages[1].content.split('账户：\n')[1].split('\n\n行情')[0]);
  n++;
  let actions = [{ type: 'hold', reason: '没有到位置' }], view = '区间内，等位置。';
  if (!acct.positions.length && n % st.every === 0) {
    const coin = ['BTC', 'NDX', 'GOLD'][Math.floor(rnd() * 3)], side = st.bias(rnd() > 0.5 ? 1 : -1) > 0 ? 'long' : 'short', d = side === 'long' ? 1 : -1, p = px[SYM[coin]];
    const rule = rnd() > 0.6;
    actions = [{ type: 'open', coin, side, leverage: st.lev, margin_pct: st.margin, stop: +(p * (1 - d * st.stop)).toFixed(2), take_profit: [{ price: +(p * (1 + d * st.tp)).toFixed(2), pct: 50 }, { price: +(p * (1 + d * st.tp * 2)).toFixed(2), pct: 50 }],
      basis: rule ? 'rule' : 'model', rule_ref: rule ? '（演示）引用交易员的一条规则' : '', reason: '（演示假数据）' + (side === 'long' ? '回踩不破，试多' : '反弹无力，试空') }];
    view = `（演示假数据）${coin} ${side === 'long' ? '偏多' : '偏空'}，小仓位试一笔。`;
  }
  return Response.json({ choices: [{ message: { content: JSON.stringify({ view, actions, notes_for_next: '（演示）等下一个位置' }) } }] });
};
globalThis.fetch = fakeFetch;
const post = (path, body) => worker.fetch(new Request('http://x' + path, { method: 'POST', headers: { 'x-run-key': 'demo', 'content-type': 'application/json' }, body: JSON.stringify(body) }), env);
const realNow = Date.now; Date.now = () => clock;
for (const trader of ['banmuxia', 'laoemo', 'bitlanglang', 'xy_xtony', 'yangmingzb', 'OuYangZhuaiBai'])
  for (const model of ['demo-a', 'demo-b', 'demo-c']) { clock += 1; await post('/api/runs', { trader, model, capital: 10000, intervalMin: 60 }); }
for (let i = 0; i < 12 * 72; i++) { // 72 hours of 5-minute ticks
  clock += 5 * 60e3;
  for (const c in px) { const r = (rnd() - 0.495) * 0.006; spike = { h: 1 + Math.max(r, 0) + 0.001, l: 1 + Math.min(r, 0) - 0.001 }; px[c] *= 1 + r; }
  for (const id of JSON.parse(kv.get('index'))) { const r = JSON.parse(kv.get('run:' + id)); if (r.status === 'running') kv.set('run:' + id, JSON.stringify(await tickRun(env, r, { now: clock, fetchImpl: fakeFetch }))); }
}
const out = process.argv[process.argv.indexOf('--export') + 1];
if (process.argv.includes('--export')) {
  const get = async p => (await worker.fetch(new Request('http://x' + p), env)).json();
  const runs = await get('/api/runs'), details = {};
  for (const r of runs) { const d = await get('/api/runs/' + r.id); const n = Math.ceil(d.equity.length / 240); d.equity = d.equity.filter((_, i) => i % n === 0 || i === d.equity.length - 1); delete d.limits; details[r.id] = d; }
  fs.writeFileSync(out, JSON.stringify({ demo: true, generatedAt: clock, models: (await get('/api/config')).models, runs, details }));
  console.log('wrote', out, runs.length, 'runs'); process.exit(0);
}
http.createServer(async (req, res) => {
  const chunks = []; for await (const c of req) chunks.push(c);
  const r = await worker.fetch(new Request('http://x' + req.url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined }), env);
  res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text());
}).listen(8788, () => console.log('demo (fake data) on http://localhost:8788  run key: demo'));
