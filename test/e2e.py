import json, time, sys
from playwright.sync_api import sync_playwright
B='http://localhost:8765'
import os, urllib.request
HERE=os.path.dirname(os.path.abspath(__file__))
OUT=os.path.join(HERE,'output'); os.makedirs(OUT,exist_ok=True)
urllib.request.urlopen(B+'/__reset').read()          # 每次執行前重置伺服器狀態，可重複執行
toks=json.load(open(os.path.join(HERE,'tokens.json'),encoding='utf-8'))
errs=[]
def watch(p,name):
    p.on('console', lambda m: errs.append(f'{name}: {m.text}') if m.type=='error' else None)
    p.on('pageerror', lambda e: errs.append(f'{name} PAGEERROR: {e}'))
with sync_playwright() as pw:
    br=pw.chromium.launch()
    host=br.new_page(viewport={'width':1366,'height':800}); watch(host,'host')
    phones=[]
    for i in range(3):
        ctx=br.new_context(viewport={'width':390,'height':844}, device_scale_factor=2)
        p=ctx.new_page(); watch(p,f'p{i+1}'); phones.append(p)
    bad=br.new_page(viewport={'width':390,'height':844}); watch(bad,'bad')

    host.goto(B+'/host?key=testkey'); host.wait_for_selector('text=準備開始')
    for i,p in enumerate(phones): p.goto(B+'/play?t='+toks[i]['token'])
    for p in phones: p.wait_for_selector('text=請等待主持人出題')
    bad.goto(B+'/play?t=nope'); bad.wait_for_selector('text=連結無效')
    host.click('#btnRefresh'); host.wait_for_selector('text=已進入 3 / 20')
    host.screenshot(path=os.path.join(OUT,'s01_host_idle.png')); phones[0].screenshot(path=os.path.join(OUT,'s02_phone_wait.png'))

    host.click('text=出第一題'); host.wait_for_selector('text=對答案')
    for p in phones: p.wait_for_selector('.opt.oA', timeout=6000)
    phones[0].screenshot(path=os.path.join(OUT,'s03_phone_q1.png'))
    # 作答：p1 B(對) p2 A(錯) p3 B(對)；p3 先答
    for idx,ch in [(2,'B'),(0,'B'),(1,'A')]:
        p=phones[idx]; p.click(f'.opt.o{ch}'); p.screenshot(path=os.path.join(OUT,f's04_sel_{idx}.png')) if idx==0 else None
        p.click('text=送出答案'); p.wait_for_selector('text=已回答：'+ch); time.sleep(0.3)
    phones[0].screenshot(path=os.path.join(OUT,'s05_phone_locked.png'))
    assert phones[0].is_disabled('text=下一題 ▶')
    host.click('#btnRefresh'); host.wait_for_selector('text=已作答 3'); host.screenshot(path=os.path.join(OUT,'s06_host_open.png'))

    host.click('button:has-text("對答案")'); host.wait_for_selector('text=答對名單')
    rows=host.locator('.list .row span:nth-child(2)').all_inner_texts()
    print('答對名單', rows); assert rows==[toks[2]['name'],toks[0]['name']], rows
    host.screenshot(path=os.path.join(OUT,'s07_host_revealed.png'))
    phones[1].wait_for_selector('text=答錯了', timeout=6000); phones[1].screenshot(path=os.path.join(OUT,'s08_phone_wrong.png'))

    host.click('button:has-text("依搶答順序抽獎")'); time.sleep(3.2)
    host.screenshot(path=os.path.join(OUT,'s09_host_winner.png'))
    win=host.locator('.nm').first.inner_text().split('\n')[0]; print('得獎', win)
    wi=[t['name'] for t in toks].index(win)
    phones[wi].wait_for_selector('text=恭喜獲得 咖啡券', timeout=6000); phones[wi].screenshot(path=os.path.join(OUT,'s10_phone_prize.png'))

    host.click('text=下一題 ▶'); host.wait_for_selector('text=第 2 題')
    phones[0].wait_for_selector('.btn.go', timeout=6000); phones[0].screenshot(path=os.path.join(OUT,'s11_phone_next_ready.png'))
    phones[0].click('.btn.go', force=True); phones[0].wait_for_selector('text=送出答案'); phones[0].screenshot(path=os.path.join(OUT,'s12_phone_q2.png'))
    # 中途重新進入：直接到第 2 題
    phones[1].reload(); phones[1].wait_for_selector('text=第 2 題'); assert phones[1].is_visible('text=送出答案')
    phones[1].click('.opt.oC'); phones[1].click('text=送出答案'); phones[1].wait_for_selector('text=已回答：C')
    phones[1].reload(); phones[1].wait_for_selector('text=已回答：C')

    # 倒退：取消第 2 題 → 回第 1 題得獎畫面
    host.click('text=◀ 倒退'); host.wait_for_selector('#modal >> text=取消出第 2 題'); host.screenshot(path=os.path.join(OUT,'s13_host_back_confirm.png'))
    host.click('#mYes'); host.wait_for_selector('text=獎品：咖啡券')
    phones[1].wait_for_selector('text=第 1 題', timeout=6000)
    # 再出第 2 題 → 第 2 人可重答（作答已作廢）
    host.click('text=下一題 ▶'); host.wait_for_selector('text=第 2 題')
    phones[1].wait_for_selector('.btn.go', timeout=6000); phones[1].click('.btn.go', force=True)
    phones[1].wait_for_selector('text=送出答案'); phones[1].screenshot(path=os.path.join(OUT,'s14_phone_reanswer.png'))

    br.close()
print('ERRORS', errs)
print('截圖：', OUT)
if errs: raise SystemExit(1)
