"""產生 README 用的截圖到 docs/images/。先執行：npm run serve:demo"""
import json, os, time, urllib.request
from playwright.sync_api import sync_playwright

B = 'http://localhost:8765'
HERE = os.path.dirname(os.path.abspath(__file__))
urllib.request.urlopen(B + '/__reset').read()   # 重置成示範資料，可重複執行
OUT = os.path.join(HERE, '..', 'docs', 'images')
os.makedirs(OUT, exist_ok=True)
toks = json.load(open(os.path.join(HERE, 'tokens.json'), encoding='utf-8'))
errs = []

def watch(p, name):
    p.on('pageerror', lambda e: errs.append(f'{name}: {e}'))

with sync_playwright() as pw:
    br = pw.chromium.launch()
    host = br.new_page(viewport={'width': 1280, 'height': 720}); watch(host, 'host')
    phones = []
    for i in range(3):
        ctx = br.new_context(viewport={'width': 390, 'height': 780}, device_scale_factor=2)
        p = ctx.new_page(); watch(p, f'p{i}'); phones.append(p)

    # 示範資料：第 1 題作答中，已有 15 人作答
    for i, p in enumerate(phones):
        p.goto(f"{B}/play?t={toks[i]['token']}")
    for p in phones:
        p.wait_for_selector('.opt.oA')
    phones[0].click('.opt.oB')
    phones[0].screenshot(path=f'{OUT}/phone-answer.png')
    phones[0].click('text=送出答案'); phones[0].wait_for_selector('text=已回答：B')
    phones[1].click('.opt.oA'); phones[1].click('text=送出答案'); phones[1].wait_for_selector('text=已回答：A')

    host.goto(f'{B}/host?key=testkey'); host.wait_for_selector('text=已作答')
    host.screenshot(path=f'{OUT}/host-question.png')

    host.click('button:has-text("對答案")'); host.wait_for_selector('text=答對名單')
    host.screenshot(path=f'{OUT}/host-reveal.png')
    phones[0].wait_for_selector('text=答對了', timeout=8000)
    phones[0].screenshot(path=f'{OUT}/phone-result.png')

    host.click('button:has-text("依搶答順序抽獎")'); time.sleep(3.3)
    host.screenshot(path=f'{OUT}/host-winner.png')

    host.click('text=下一題 ▶'); host.wait_for_selector('text=第 2 題')
    phones[0].wait_for_selector('.btn.go', timeout=8000); time.sleep(0.4)
    phones[0].screenshot(path=f'{OUT}/phone-next.png')

    qr = br.new_page(viewport={'width': 900, 'height': 560}); watch(qr, 'qr')
    qr.goto(f'{B}/qr'); qr.wait_for_selector('text=已產生')
    qr.screenshot(path=f'{OUT}/qr-generator.png')
    br.close()

print('errors:', errs)
print(sorted(os.listdir(OUT)))
