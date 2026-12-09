// Lists the pictures in public/avatars/ and writes public/avatars.json so the page knows which traders have one.
// File name = trader id, e.g. public/avatars/banmuxia.jpg. Runs on every Vercel build; run it by hand for a local preview.
import fs from 'node:fs';
const dir = new URL('../public/avatars/', import.meta.url), ids = JSON.parse(fs.readFileSync(new URL('../public/traders.json', import.meta.url), 'utf8')).map(t => [t.id, t.name]);
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => /\.(jpe?g|png|webp|gif|avif)$/i.test(f)) : [], map = {};
for (const [id] of ids) { const f = files.find(x => x.replace(/\.[^.]+$/, '').toLowerCase() === id.toLowerCase()); if (f) map[id] = f; }
fs.writeFileSync(new URL('../public/avatars.json', import.meta.url), JSON.stringify(map));
const missing = ids.filter(([id]) => !map[id]);
console.log(`avatars: ${Object.keys(map).length}/${ids.length}` + (missing.length ? ' · 还没有头像：' + missing.map(([id, n]) => `${n}(${id})`).join('、') : ''));
