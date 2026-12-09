// Prompt assembly + OpenRouter call. Swap `callModel` to change provider.
const OPENROUTER = 'https://openrouter.ai/api/v1/chat/completions';

const limitLines = (L, M = {}) => [
  `- 只能交易这几个标的，动作里的 coin 写代号：${L.coins.map(k => `${k}（${M[k]?.name || k}）`).join('、')}。都是 Hyperliquid 永续，模拟成交`,
  `- 账户实际杠杆上限 ${L.maxAccountLev} 倍；单笔开仓杠杆上限 ${L.maxTradeLev} 倍，且不超过交易所对该标的允许的最高杠杆` + (L.altTradeLev && L.coins.some(k => M[k]?.class === 'alt') ? `；山寨币 ${L.altTradeLev} 倍` : ''),
  L.riskPerTradePct ? `- 单笔打到止损最多亏账户的 ${L.riskPerTradePct}%` : null,
  L.slices ? `- 本金分 ${L.slices} 份，单笔保证金最多一份` : null,
  L.maxStopDistPct ? `- 止损距离不超过开仓价的 ${L.maxStopDistPct}%` : null,
  L.noAddAgainstPct ? `- 价格逆着持仓走超过 ${L.noAddAgainstPct}% 后不许加仓` : null,
  L.maxAdverseMovePct ? `- 持仓反向波动到 ${L.maxAdverseMovePct}% 会被强制平掉` : null,
  L.haltConsecutiveStops ? `- 连续 ${L.haltConsecutiveStops[0]} 笔止损后暂停开新仓` : null,
  `- 账户从高点回撤 ${L.haltDrawdownPct}% 会全部平仓并停跑`,
  '- 每笔开仓必须带止损；止损只能收紧不能放宽',
].filter(Boolean).join('\n');

export function buildMessages({ agentPrompt, traderName, limits, markets, account, market, notes, nowIso }) {
  const system = `${agentPrompt}

————————
# 运行环境（由 Donut 模拟盘追加，优先级高于上文的「输出格式」）

你现在在模拟盘里按 ${traderName} 的风格管理一个账户。没有真钱，成交是按 Hyperliquid 行情模拟的。上文「做不了的」里写的「不下单」在这里不适用：你要给出具体动作。

## 两类判断，必须分开标
1. \`basis: "rule"\`：这一步能在上文的规则里找到依据。把依据的那条规则原话或出处写进 \`rule_ref\`。
2. \`basis: "model"\`：${traderName} 的公开材料没讲到这一步（多数是方向和入场时机），是你自己补的判断。\`rule_ref\` 留空，不要编他没说过的话，也不要说成是他的观点。

资料不够时你可以自己判断方向、入场、止损和止盈位置，这部分就是你这个模型的风格。没把握就 hold，不开仓不算错。

标的里有纳指和黄金，它们不是加密货币。${traderName} 的规则多数是针对 BTC 和币圈讲的：资金管理和风控的规则照样适用；资金费率、山寨币、链上这类只对币成立的规则不要硬套到纳指和黄金上。他的材料没讲过怎么看纳指或黄金时，这两个标的的方向判断一律标 model。

## 硬上限（代码强制执行，超了会被截断或拒绝，不用试探）
${limitLines(limits, markets)}

你可以在这些上限以内自己选杠杆、仓位和止损距离。

## 只输出一个 JSON 对象，不要别的文字
{
  "view": "两三句话：现在怎么看，为什么",
  "actions": [
    {"type": "open", "coin": "BTC", "side": "long|short", "leverage": 3, "margin_pct": 10,
     "stop": 0, "take_profit": [{"price": 0, "pct": 50}],
     "basis": "rule|model", "rule_ref": "", "reason": "一句话"},
    {"type": "close", "coin": "BTC", "pct": 100, "reason": ""},
    {"type": "move_stop", "coin": "BTC", "stop": 0, "reason": ""},
    {"type": "hold", "reason": ""}
  ],
  "notes_for_next": "留给下一次决策的自己：在等什么位置、什么条件，不超过 200 字"
}
margin_pct 是这笔保证金占账户权益的百分比。价格都用美元数字。`;

  const user = `时间：${nowIso}

账户：
${JSON.stringify(account)}

行情和指标（已算好，直接用）：
${JSON.stringify(market)}

上一次你留的备注：
${notes || '（第一次决策，没有备注）'}

给出这一次的决策 JSON。`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

export function parseDecision(text) {
  if (!text) return null;
  const s = text.indexOf('{'), e = text.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try { const j = JSON.parse(text.slice(s, e + 1)); return j && typeof j === 'object' ? j : null; } catch { return null; }
}

export class RateLimited extends Error {}

// `reasoning`: effort level for models whose endpoint refuses to run with reasoning off (e.g. "low"); otherwise it is turned off.
export async function callModel({ apiKey, model, messages, reasoning = null, fetchImpl = fetch, retryWaitMs = 4000 }) {
  let r;
  for (let attempt = 0; ; attempt++) {
    r = await fetchImpl(OPENROUTER, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', 'x-title': 'Donut KOL paper trading' },
      body: JSON.stringify({ model, messages, temperature: 0.4, max_tokens: reasoning ? 4000 : 1200, response_format: { type: 'json_object' }, reasoning: reasoning ? { effort: reasoning } : { enabled: false } }),
    });
    if (r.status !== 429 || attempt >= 2) break;
    await new Promise(ok => setTimeout(ok, retryWaitMs * (attempt + 1)));
  }
  // 401/402 (dead key, out of credit) pause the run like a rate limit instead of filling it with error decisions
  if (r.status === 429 || r.status === 402 || r.status === 401) throw new RateLimited(`openrouter ${r.status}: ${(await r.text()).slice(0, 200)}`);
  if (!r.ok) throw new Error(`openrouter ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const msg = j.choices?.[0]?.message || {};
  return { text: msg.content || msg.reasoning || '', usage: j.usage || null };
}
