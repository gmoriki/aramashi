"""Offline Chrome timing and result parity checks. Pass one or more Astro dist directories."""
import argparse
import asyncio
import json
from pathlib import Path
from statistics import median
from urllib.parse import urlsplit
from playwright.async_api import async_playwright

QUERIES = ["学生募集停止", "大学分科会", "資金ショート", "大学", "大学分科会 募集停止", "該当なし試験92471"]

# Require a real result mutation, then wait for the next frame after both the
# coverage message and results have settled. No previous query may satisfy this.
INPUT = """async ([mobile, steps, interval]) => {
 const input=document.querySelector(mobile?'#mob-search-input':'#archive-search');
 const box=document.querySelector(mobile?'#mob-search-results':'#archive-count');
 const root=document.querySelector(mobile?'#mob-search-results':'#panel-archive');
 const note=document.querySelector(mobile?'#mobile-coverage':'#view-coverage');
 const frame=()=>new Promise(requestAnimationFrame);
 for (let q of steps.slice(0,-1)) {
   input.value=q;input.dispatchEvent(new Event('input',{bubbles:true}));
   await new Promise(r=>setTimeout(r,interval));
 }
 let changed=false, first=null, pending=false;
 const obs=new MutationObserver(()=>{changed=true});
 obs.observe(box,{childList:true,subtree:true});
 const status=new MutationObserver(()=>{pending=true});
 status.observe(note,{childList:true,subtree:true,attributes:true});
 const start=performance.now();
 input.value=steps.at(-1); input.dispatchEvent(new Event('input',{bubbles:true}));
 while (performance.now()-start < 5000) {
   await frame();
   if (changed && first===null) first=performance.now()-start;
   if (changed && pending && note.textContent.includes('全文検索ではありません')) {
     await frame();
     const done=performance.now()-start;
     obs.disconnect(); status.disconnect();
     return {first,done,links:[...root.querySelectorAll('a[href*=".pdf#page="]')].map(a=>a.href),
       rows:[...root.querySelectorAll('[data-sr-mid],tr[data-open-meeting]')].map(r=>r.dataset.srMid||r.dataset.openMeeting)};
   }
 }
 throw Error('Search did not settle: '+steps.at(-1)+' '+note.textContent);
}"""


async def run(browser, root, mobile, delay, repeats):
    events = []
    async def serve(route):
        url = urlsplit(route.request.url)
        if url.netloc != "local.test":
            return await route.abort()
        path = (root / url.path.lstrip("/")).resolve()
        if path.is_dir():
            path = path / "index.html"
        if not path.is_relative_to(root) or not path.is_file():
            return await route.fulfill(status=404,body="")
        if "/page-terms/" in url.path or path.name == "search-extra.json":
            events.append([path.name, path.stat().st_size])
            await asyncio.sleep(delay / 1000)
        await route.fulfill(path=path)

    ctx = await browser.new_context(viewport={"width":390 if mobile else 1280,"height":820},
                                    service_workers="block", is_mobile=mobile, has_touch=mobile)
    await ctx.route("**/*",serve)
    await ctx.add_init_script("sessionStorage.setItem('aramashi:intro-seen-session:v1','1')")
    page = await ctx.new_page()
    await page.goto("https://local.test/timeline/" + ("" if mobile else "#archive"))
    await page.locator("#mob-open-search" if mobile else "#archive-search").wait_for(state="visible")
    if mobile:
        await page.locator("#mob-open-search").tap()
    rows=[]
    cases=[("cold",["学生募集停止"],0),("typing",["教","教員","教員養","教員養成"],90)]
    cases += [("prime",[q],0) for q in QUERIES]
    cases += [("warm",[q],0) for _ in range(repeats) for q in QUERIES]
    for kind, steps, interval in cases:
        data=await page.evaluate(INPUT,[mobile,steps,interval])
        rows.append(dict(kind=kind,query=steps[-1],requests=events.copy(),**data))
        events.clear()
    assert rows[0]["links"] == rows[2]["links"] and rows[0]["links"]
    assert not rows[-1]["links"] and not rows[-1]["rows"]
    await ctx.close()
    return rows


async def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("dist",type=Path,nargs="+")
    ap.add_argument("--delay",type=int,default=60)
    ap.add_argument("--repeats",type=int,default=3)
    ap.add_argument("--output",type=Path,required=True)
    args=ap.parse_args()
    results={}
    async with async_playwright() as pw:
        browser=await pw.chromium.launch(channel="chrome")
        for mobile in (False,True):
            reference=None
            for folder in args.dist:
                rows=await run(browser,folder.resolve(),mobile,args.delay,args.repeats)
                key=f"{folder} {'mobile' if mobile else 'desktop'}"
                results[key]=rows
                args.output.write_text(json.dumps(results,ensure_ascii=False))
                signature=[(r["rows"],r["links"]) for r in rows]
                if reference is not None:
                    assert reference==signature, key
                reference=signature
                warm=[r for r in rows if r["kind"]=="warm"]
                print(key,"cold/typed/warm ms",*[round(r["done"]) for r in rows[:2]],
                      round(median(r["done"] for r in warm)), "first warm",round(median(r["first"] for r in warm)),
                      "typed requests",len(rows[1]["requests"]),"warm requests",sum(len(r["requests"]) for r in warm),flush=True)
        await browser.close()

if __name__=="__main__":
    asyncio.run(main())
