"""After npm run build, run with Python Playwright and local Chrome. No external requests."""
import json
from pathlib import Path
from urllib.parse import urlparse

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1] / "dist"
VISUALS = json.loads((ROOT / "api/v1/visuals.json").read_text(encoding="utf-8"))
BASE = "https://local.test/visuals/"


def serve(route):
    url = urlparse(route.request.url)
    if url.hostname != "local.test":
        return route.abort()
    path = (ROOT / url.path.lstrip("/")).resolve()
    if path.is_dir():
        path = path / "index.html"
    if not path.is_relative_to(ROOT) or not path.is_file():
        return route.fulfill(status=404, body="")
    route.fulfill(path=path)


def check(browser, mobile):
    context = browser.new_context(
        viewport={"width": 390 if mobile else 1280, "height": 820},
        has_touch=mobile, is_mobile=mobile,
    )
    page = context.new_page()
    page.route("**/*", serve)
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))

    def activate(button):
        if mobile:
            button.tap()
        else:
            button.press("Enter")

    slugs = [f.parent.name for f in (ROOT / "visuals").glob("*/index.html")]
    assert len(slugs) >= 7
    for slug in sorted(slugs, key=lambda name: name == "recent-network"):
        page.goto(BASE + slug + "/")
        expect(page.locator(f'article[data-vg-slug="{slug}"]')).to_be_visible()

    rows = page.locator("#vgNetPair [data-rn-open-meeting]")
    for key, window in VISUALS["recentNetwork"]["windows"].items():
        edge = max(window["edges"], key=lambda e: e["co"])
        period = page.locator(f'[data-rn-win="{key}"]')
        period.click()
        topic = page.locator("#vgNetTopic")
        topic.select_option(str(edge["s"]))
        pair = page.locator(f'[data-rn-pair="{edge["t"]}"]')
        activate(pair)
        expect(rows).to_have_count(edge["co"])
        assert rows.evaluate_all("buttons => buttons.map(b => b.dataset.rnOpenMeeting)") == edge["meetingIds"]
        row = rows.last
        row.scroll_into_view_if_needed()
        before = row.bounding_box()["y"]
        activate(row)
        expect(page.locator('#sheet-body .official-bar a[href^="https://"]').first).to_be_attached()
        expect(page.locator("#sheet-close")).to_be_focused()
        if mobile:
            page.locator("#sheet-close").tap()
        else:
            page.keyboard.press("Escape")
        expect(row).to_be_focused()
        expect(topic).to_have_value(str(edge["s"]))
        expect(period).to_have_attribute("aria-pressed", "true")
        expect(pair).to_have_attribute("aria-expanded", "true")
        assert abs(row.bounding_box()["y"] - before) < 5
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")

    # A real navigation discards the dialog and the in-memory canvas state.
    activate(row)
    page.locator("#sheet-full-link").click()
    page.wait_for_url("**/meetings/*/")
    page.go_back()
    for reload_page in (False, True):
        if reload_page:
            page.reload()
        expect(row).to_be_focused()
        expect(topic).to_have_value(str(edge["s"]))
        expect(period).to_have_attribute("aria-pressed", "true")
        expect(pair).to_have_attribute("aria-expanded", "true")
        assert abs(row.bounding_box()["y"] - before) < 5, (before, row.bounding_box())
    # A failed detail fetch falls back to the full page.
    page.route("**/api/v1/meetings/*.json", lambda route: route.fulfill(status=503, body=""))
    activate(row)
    page.wait_for_url("**/meetings/*/")
    page.go_back()
    expect(row).to_be_focused()
    expect(pair).to_have_attribute("aria-expanded", "true")
    page.unroute("**/api/v1/meetings/*.json")
    page.keyboard.press("Escape")
    expect(pair).to_be_focused()
    expect(pair).to_have_attribute("aria-expanded", "false")
    expect(topic).to_have_value(str(edge["s"]))
    page.locator("#vg-dock-fs").click()
    activate(pair)
    expect(rows.first).to_be_in_viewport()
    page.keyboard.press("Escape")
    expect(pair).to_be_focused()
    page.keyboard.press("Escape")

    # Check the same national Diet and term labels as meeting detail pages.
    labels = VISUALS["recentNetwork"]["meetingLabels"]
    for kind in ("diet", "term"):
        for candidate in window["edges"]:
            mid = next((mid for mid in candidate["meetingIds"]
                        if (labels[mid][3] == "diet-mext" if kind == "diet" else labels[mid][4])), None)
            if not mid:
                continue
            topic.select_option(str(candidate["s"]))
            activate(page.locator(f'[data-rn-pair="{candidate["t"]}"]'))
            _, _, number, _, term = labels[mid]
            expected = f"第{number}回国会" if kind == "diet" else f"{term} 第{number}回"
            expect(rows.nth(candidate["meetingIds"].index(mid))).to_contain_text(expected)
            break

    old = json.loads(json.dumps(VISUALS))
    network = old["recentNetwork"]
    network.pop("meetingLabels")
    for window in network["windows"].values():
        for edge in window["edges"]:
            edge.pop("meetingIds")
    page.route("**/api/v1/visuals.json*", lambda route: route.fulfill(json=old))
    page.reload()
    edge = max(network["windows"]["3m"]["edges"], key=lambda e: e["co"])
    page.locator("#vgNetTopic").select_option(str(edge["s"]))
    activate(page.locator(f'[data-rn-pair="{edge["t"]}"]'))
    expect(page.locator("#vgNetPair")).to_contain_text("代表例のみ表示")
    expect(rows).to_have_count(len(edge["sampleMeetings"]))
    # Reordered nodes and missing endpoints must not break the canvas.
    window = network["windows"]["3m"]
    window["nodes"].reverse()
    window["edges"].append({**edge, "t": 9999})
    page.reload()
    expect(rows).to_have_count(len(edge["sampleMeetings"]))
    assert not errors, errors
    context.close()
    print("PASS", "touch" if mobile else "keyboard", len(slugs), "plates, both periods, legacy data")


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(channel="chrome")
        for touch in (False, True):
            check(chrome, touch)
        chrome.close()
