// Lists Hyperliquid perp markets that look like Nasdaq / QQQ / gold, across the default dex and
// every builder-deployed (HIP-3) dex, so you can pick the symbols for src/markets.json.
// Run: npm run markets
const INFO = 'https://api.hyperliquid.xyz/info';
const info = body => fetch(INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
const want = /(100|NDX|NAS|QQQ|GOLD|XAU|PAXG|^BTC$)/i, rows = [];
const dexs = ['', ...((await info({ type: 'perpDexs' })) || []).filter(Boolean).map(d => d.name)];
for (const dex of dexs) {
  try {
    const [meta, ctxs] = await info({ type: 'metaAndAssetCtxs', ...(dex ? { dex } : {}) });
    meta.universe.forEach((u, i) => { if (!u.isDelisted && want.test(u.name.split(':').pop())) rows.push({ dex: dex || '(默认)', symbol: u.name, maxLeverage: u.maxLeverage, price: +ctxs[i].markPx, vol24hUsd: Math.round(+ctxs[i].dayNtlVlm) }); });
  } catch (e) { console.log('读不到 dex', dex, String(e.message || e)); }
}
console.table(rows.sort((a, b) => b.vol24hUsd - a.vol24hUsd));
console.log('把选中的 symbol 和 dex 填进 src/markets.json。同一个标的有多个市场时，选成交量大的。');
