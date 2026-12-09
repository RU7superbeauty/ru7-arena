// Real-network check of the Hyperliquid reader for the three markets. No keys needed, sends no orders.
// Run: npm run smoke        If a market is reported missing, run: npm run markets
import markets from '../src/markets.json' with { type: 'json' };
import { assetCtxs, snapshot, pathSince } from '../src/hl.js';
const ctx = await assetCtxs(markets);
for (const [key, m] of Object.entries(markets)) {
  if (!ctx[key]) { console.log(`${key}  ← Hyperliquid 上没找到 ${m.symbol}（dex: ${m.dex || '默认'}）。跑 npm run markets 看可用的标的，再改 src/markets.json`); process.exitCode = 1; }
}
const s = await snapshot(Object.fromEntries(Object.entries(markets).filter(([k]) => ctx[k])));
for (const [k, v] of Object.entries(s)) {
  const bad = ['price', 'weeklyMA20', 'dailyATR14'].filter(x => !(v[x] > 0)).concat(['ma20', 'ma60', 'ma120'].filter(x => !(v.dailyMA[x] > 0)));
  console.log(k, `(${markets[k].symbol})`, 'price', v.price, 'max lev', ctx[k].maxLeverage, '24h vol $', Math.round(ctx[k].dayVolumeUsd), 'wMA20', v.weeklyMA20, 'dMA120', v.dailyMA.ma120, bad.length ? '  ← K 线历史不够，缺：' + bad.join(',') : '  ok');
  const p = await pathSince(markets[k].symbol, Date.now() - 3600e3);
  if (p.length < 10) { console.log('   ← 最近一小时的 5 分钟 K 线只有', p.length, '根'); process.exitCode = 1; }
}
console.log(process.exitCode ? '\n有问题，先别部署。' : '\n三个标的都能正常读。');
