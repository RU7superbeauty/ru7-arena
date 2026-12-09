# RU7 Arena

把 22 位交易员的风格 / agent / 硬上限，接到不同大模型上，在 Hyperliquid 公开行情上做**模拟盘与回测**（BTC、纳指、黄金）。

线上：https://arena.ru7.one  
后端 Worker：`https://donut-kol-paper.ruqihu.workers.dev`

> 只做模拟。不读钱包、不下真实单。交易员材料未经授权，不构成投资建议。

## 仓库结构

| 路径 | 作用 |
| --- | --- |
| `public/` | 前端静态站（Vercel 输出目录） |
| `tools/` | 头像索引、公开版 traders 生成 |
| `worker/` | Cloudflare Worker：行情、风控、模型调用、回测推进 |
| `vercel.json` | 前端部署配置 |

## 协作时优先改这些

调参、改规则、换模型，基本落在这些文件：

1. **`worker/src/prompts.json`** — 每位交易员的 agent 提示词  
2. **`worker/src/limits.json`** — 杠杆 / 仓位 / 止损 / 熔断等硬上限  
3. **`worker/src/models.json`** — 页面可选模型 ↔ OpenRouter ID（可加 `reasoning`）  
4. **`worker/src/engine.js`** — 风控闸门与模拟成交  
5. **`worker/src/llm.js`** — 拼 prompt、调模型、解析 JSON  
6. **`public/traders.json` + `public/arena.js`** — 前端展示与开跑流程  

改完 Worker 后需要 `cd worker && npx wrangler deploy`；改前端后 `vercel --prod --yes --scope ru7s-projects`（或走 Git 接入自动部署）。

## 本地预览

```bash
# 终端 1：假行情 + 假模型后端，口令 demo
cd worker
npm install
npm test
npm run demo

# 终端 2：静态页
cd public
python -m http.server 8790
```

打开 http://localhost:8790 ，右上角设置：

- 后端：`http://localhost:8788`
- 口令：`demo`

## 部署注意

- **密钥不要进仓库**：`OPENROUTER_API_KEY`、`RUN_KEY` 只用 `wrangler secret put`。  
- `worker/wrangler.toml` 里的 KV namespace id、`ALLOWED_ORIGIN` 可以进仓库。  
- 生产 CORS 已放行 `https://arena.ru7.one` 与 artifact 域名。

## 建议的协作方式

1. 开 issue 写清要调的点（例如「某交易员止损过宽」「Neon 推理 token 太贵」）。  
2. 从 `main` 拉分支改 `prompts` / `limits` / `engine`。  
3. 本地 `npm test` + 必要时小窗口回测验证。  
4. PR 里写清：改了谁、预期行为、有没有动模型或费用。
