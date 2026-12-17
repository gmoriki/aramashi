"""Offline Chrome smoke test for the council pilot. Run after npm run build.

Default: python3 tests/council_pages.py --site dist
Small preflight fixture: python3 tests/council_pages.py --shards .local/sharded
"""
import argparse
import json
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urlparse

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
CASES = [
    ("学生募集停止", "daigaku-bunkakai-194", "20261112-mxt_koutou01-000053084_003.pdf"),
    ("資金ショート", "shidai-2040-2", "20250424-mxt-sigakugy-000041754_07.pdf"),
]


def show_link(link, mobile, title):
    expect(link).to_have_count(1)
    details = link.locator("xpath=ancestor::details")
    if details.count() and not link.is_visible():
        summary = details.locator("summary")
        summary.tap() if mobile else summary.click()
    expect(link).to_be_visible()
    expect(link).to_have_attribute("target", "_blank")
    assert {"noopener", "noreferrer"} <= set((link.get_attribute("rel") or "").split())
    expect(link).to_contain_text("公式PDF 2ページ")
    expect(link).to_contain_text(title)


def check(browser, shards, mobile, query, mid, filename, ime=None):
    meeting = json.loads((DIST / "api/v1/meetings" / f"{mid}.json").read_bytes())["meeting"]
    url = "https://www.mext.go.jp/content/" + filename
    doc, = [d for d in meeting["documents"] if d["url"] == url]
    target = f'a[href="{url}#page=2"]'
    version = json.loads((shards / "search-extra.json").read_bytes())["pageIndex"]
    requested = set()
    errors = []

    def serve(route):
        parsed = urlparse(route.request.url)
        if parsed.netloc != "local.test" or parsed.scheme != "https":
            return route.abort()
        if parsed.path == "/api/v1/search-extra.json" or parsed.path.startswith("/api/v1/page-terms/"):
            folder = shards
            name = parsed.path[len("/api/v1/"):]
            requested.add(name)
        else:
            folder = DIST
            name = parsed.path.lstrip("/")
        path = (folder / name).resolve()
        if path.is_dir():
            path = (path / "index.html").resolve()
        if not path.is_relative_to(folder) or not path.is_file():
            if folder == shards:
                errors.append("Missing shard " + name)
            return route.fulfill(status=404, body="")
        return route.fulfill(path=path)

    context = browser.new_context(viewport={"width": 390 if mobile else 1280, "height": 820},
                                  service_workers="block", has_touch=mobile, is_mobile=mobile)
    try:
        context.route("**/*", serve)
        page = context.new_page()
        page.set_default_timeout(6000)
        page.on("pageerror", lambda error: errors.append(str(error)))
        base = "https://local.test/timeline/"
        detail_path = f"/meetings/{mid}/"
        def check_scope(selector):
            note = page.locator(selector)
            expect(note).to_be_visible()
            expect(note).to_contain_text("215資料")
            expect(note).to_contain_text("4141ページ")
            expect(note).to_contain_text("全文検索ではありません")
            assert note.evaluate("el => el.scrollWidth <= el.clientWidth + 1")
        if ime:
            page.add_init_script("sessionStorage.setItem('aramashi:intro-seen-session:v1','1')")
            page.goto("https://local.test/about/" if ime=="global" else base+("" if mobile else "#archive"))
            if mobile:
                page.locator("#mob-open-search").tap()
            elif ime!="view":
                page.keyboard.press("Control+k")
            field = page.locator("#"+dict(view="archive-search",command="cmd-input",
                                         mobile="mob-search-input",**{"global":"global-cmd-input"})[ime])
            expect(field).to_be_visible()
            field.evaluate("""el => {
              el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
              el.value='がくせい';
              el.dispatchEvent(new InputEvent('input',{bubbles:true,isComposing:true}));
            }""")
            page.wait_for_timeout(400)
            assert not any(n.startswith("page-terms/") for n in requested), requested
            field.evaluate("""(el,q) => {
              el.value=q;
              el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:q}));
            }""", query)
            check_scope("#"+ime+"-coverage")
            assert any("/docs-" in n for n in requested) and not errors, (requested,errors)
            if ime != "view":
                before = requested.copy()
                field.evaluate("""el => {
                  el.value='教員養成';
                  el.dispatchEvent(new InputEvent('input',{bubbles:true}));
                  el.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
                  el.value='だいがく';
                }""")
                page.keyboard.press("Escape")
                if mobile:
                    wrap = page.locator("#mob-sheet-wrap")
                    expect(wrap).to_have_attribute("aria-hidden", "true")
                    expect(wrap).to_have_css("pointer-events", "none")
                else:
                    expect(field).to_be_hidden()
                field.evaluate("""el => {
                  el.value='大学';
                  el.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:el.value}));
                }""")
                page.wait_for_timeout(250)
                assert before == requested and not errors, (requested-before,errors)
            print("PASS IME",ime)
            return
        if mobile:
            page.goto(base)
            page.locator("#mob-open-search").tap()
            page.locator("#mob-search-input").fill(query)
            results = page.locator("#mob-search-results")
            show_link(results.locator(target), True, doc["title"])
            check_scope("#mobile-coverage")
            button = results.locator(f'button[data-sr-mid="{mid}"]')
            if button.count():
                button.tap()
                expect(page.locator("#mob-sheet-content .mob-sheet-h")).to_have_text(meeting["headline"])
                expect(page.locator(f'.mob-sheet-sub-btn[href="{detail_path}"]')).to_be_visible()
            else:
                results.locator(f'a[href="{detail_path}"]').tap()
                expect(page).to_have_url("https://local.test" + detail_path)
                expect(page.locator(f'a[href="{url}"]').first).to_be_attached()
        else:
            page.goto(base + "?" + urlencode({"q": query}) + "#archive")
            row = page.locator(f'#panel-archive tr[data-open-meeting="{mid}"]')
            show_link(row.locator(".keyword-pages " + target), False, doc["title"])
            expect(page.locator("#intro-modal-backdrop")).to_have_attribute("data-open", "false")
            check_scope("#view-coverage")
            row.press("Enter")
            expect(page.locator("#sheet-path")).to_contain_text(f'第{meeting["sessionNumber"]}回')
            expect(page.locator("#sheet-full-link")).to_have_attribute("href", detail_path)
            show_link(page.locator("#sheet-body .keyword-pages " + target), False, doc["title"])
            page.keyboard.press("Escape")
            expect(page.locator("#archive-search")).to_have_value(query)
            expect(row).to_be_visible()
        if not mobile:
            search = page.locator("#archive-search")
            note = page.locator("#view-coverage")
            expect(note).to_contain_text("差し替え")
            search.focus()
            page.keyboard.press("Control+k")
            new_query = "資金ショート" if query == "学生募集停止" else "学生募集停止"
            page.locator("#cmd-input").fill(new_query)
            page.locator("#cmd-list").get_by_text("候補ページをすべて見る", exact=True).click()
            expect(search).to_have_value(new_query)
            assert parse_qs(urlparse(page.url).query)["q"] == [new_query]
            expect(page.locator("#panel-archive .keyword-pages").first).to_be_visible()
            page.evaluate("window.dispatchEvent(new CustomEvent('open-visuals-plate'))")
            expect(page.locator("#panel-visuals")).not_to_have_class("hidden")
            expect(note).to_be_hidden()
            page.evaluate("location.hash = 'archive'")
            expect(search).to_be_visible()
            expect(note).to_contain_text("全文検索ではありません")
            search.fill("該当なしテスト92471")
            expect(page.locator("#panel-archive tr[data-open-meeting]")).to_have_count(0)
            expect(note).to_contain_text("全文検索ではありません")
            page.route("**/page-terms/**", lambda route: route.fulfill(status=503,body=""))
            search.fill("大学分科会")
            expect(note).to_contain_text("検索できませんでした")
            expect(page.locator("#panel-archive tr[data-open-meeting]").first).to_be_visible()
            search.fill("")
            expect(note).to_be_hidden()
        assert not errors, errors
        assert "search-extra.json" in requested
        assert any(name.startswith(f"page-terms/{version}/docs-") for name in requested)
        assert all(name == "search-extra.json" or name.startswith(f"page-terms/{version}/")
                   for name in requested), requested
        print("PASS", "mobile" if mobile else "desktop", query, mid, "page 2",
              "shards", len(requested) - 1)
    finally:
        context.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shards", type=Path, default=DIST / "api/v1")
    parser.add_argument("--site", type=Path)
    args = parser.parse_args()
    if args.site:
        DIST = args.site.resolve()
        folder = DIST / "api/v1"
    else:
        folder = args.shards.resolve()
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(channel="chrome")
        try:
            for mode in ("view","command","global","mobile"):
                check(chrome, folder, mode=="mobile", *CASES[0], ime=mode)
            for touch in (False, True):
                for case in CASES:
                    check(chrome, folder, touch, *case)
        finally:
            chrome.close()
