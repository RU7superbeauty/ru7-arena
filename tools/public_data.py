# Builds public/traders.json from the internal trader data: removes local paths and internal file names,
# and renames "Donut 默认" (defaults we added) to "本站默认" because this page is not a Donut page.
import json, re, sys
src = sys.argv[1] if len(sys.argv) > 1 else '/home/claude/donut/traders.json'
T = json.load(open(src, encoding='utf-8'))
def scrub(s):
    s = re.sub(r'外接硬盘\s*`E:\\[^`]*`', '本地存档', s)
    s = re.sub(r'`E:\\[^`]*`', '本地存档', s)
    s = re.sub(r'E:\\交易\\[^\s，。；）)`]*', '本地存档', s)
    s = s.replace('外接硬盘', '本地存档')
    s = re.sub(r'`kol_skills/[^`]+`', '本页「规则出处」', s)
    s = s.replace('是 11 个里最适合', '是这批里最适合').replace('这是 11 个 agent 里最薄的一个', '这是这批里材料最薄的一个')
    s = s.replace('Donut 默认', '本站默认').replace('Donut 自己的', '本站自己的').replace('交给 Donut 跑', '交给 agent 跑')
    return s
for x in T:
    for k in ('agent', 'skill', 'preset'):
        if x.get(k): x[k] = scrub(x[k])
    x['limits']['src'] = {k: scrub(v) for k, v in x['limits']['src'].items()}
blob = json.dumps(T, ensure_ascii=False)
for bad in ('E:\\\\', 'kol_skills/', 'Donut 默认', 'C:\\\\'):
    assert bad not in blob, bad
open('public/traders.json', 'w', encoding='utf-8').write(blob)
print(len(T), 'traders', round(len(blob) / 1e3), 'KB')
