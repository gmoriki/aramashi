"""Run after npm run build with Python Playwright and Chrome. All requests stay offline."""
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

DIST = Path(__file__).resolve().parents[1] / "dist"
MEETING = "old-chukyo-1309416"
WIDGET = """
window.turnstile = {
  render(el, options) {
    const box = document.createElement('div');
    box.style.height = options.size === 'compact' ? '140px' : '65px';
    box.style.width = options.size === 'compact' ? '150px' : '300px';
    el.replaceChildren(box);
    options.callback('test-token');
    return 'test-widget';
  },
  remove() {},
};
"""


def check(browser, width, height):
    submissions = []

    def serve(route):
        url = urlsplit(route.request.url)
        if url.hostname == "challenges.cloudflare.com":
            return route.fulfill(content_type="application/javascript", body=WIDGET)
        if url.hostname != "local.test":
            return route.abort()
        if url.path == "/api/feedback":
            submissions.append(route.request.post_data_json)
            return route.fulfill(json={"ok": True})
        path = (DIST / url.path.lstrip("/")).resolve()
        if path.is_dir():
            path = path / "index.html"
        if not path.is_relative_to(DIST) or not path.is_file():
            return route.fulfill(status=404, body="")
        return route.fulfill(path=path)

    page = browser.new_page(viewport={"width": width, "height": height}, is_mobile=width < 768,
                            has_touch=width < 768, service_workers="block", reduced_motion="reduce")
    page.route("**/*", serve)
    page.goto(f"https://local.test/meetings/{MEETING}/")
    trigger = page.locator("[data-feedback-meeting]").first
    dialog = page.locator("#feedback-sheet")
    dialog.evaluate("el => el.dataset.sitekey = 'offline-test'")
    text = dialog.locator("textarea")
    email = dialog.locator("#feedback-email")
    chip = dialog.locator("#feedback-context")
    submit = dialog.locator("button[type=submit]")
    trigger.click()
    expect(chip).to_contain_text(MEETING)
    expect(dialog.locator("#feedback-close")).to_be_focused()
    page.keyboard.press("Tab")
    expect(dialog.locator("input:checked")).to_be_focused()
    page.keyboard.press("ArrowRight")
    expect(dialog.locator("input[value=request]")).to_be_checked()
    text.fill("文字を選択して背景まで移動")
    expect(submit).to_be_enabled()
    box = text.bounding_box()
    page.mouse.move(box["x"] + 122, box["y"] + 20)
    page.mouse.down()
    page.mouse.move(2, box["y"] + 20, steps=8)
    page.mouse.up()
    expect(dialog).to_be_visible()
    expect(text).to_have_value("文字を選択して背景まで移動")
    chip.click()
    expect(chip).to_be_hidden()
    expect(text).to_be_focused()
    dialog.locator("summary").click()
    expect(email).to_be_enabled()
    assert email.evaluate("""el => {
        const body = el.closest('.fb-body').getBoundingClientRect(), field = el.getBoundingClientRect();
        return field.top >= body.top && field.bottom <= body.bottom;
    }""")
    email.fill("test@example.invalid")
    page.mouse.click(2, 2)
    expect(dialog).to_be_hidden()
    expect(email).to_be_disabled()
    expect(email).to_have_value("")
    trigger.click()
    expect(text).to_have_value("")
    expect(chip).to_be_visible()
    assert dialog.locator(".fb-body").evaluate("el => el.scrollTop") == 0
    text.fill("オフラインで確認")
    expect(submit).to_be_enabled()
    for theme in ("light", "dark", "light"):
        page.evaluate("t => document.documentElement.dataset.theme = t", theme)
        submit.hover()
        assert dialog.evaluate("""el => el.scrollHeight === el.clientHeight &&
            el.getBoundingClientRect().bottom <= innerHeight && el.getBoundingClientRect().top >= 0 &&
            [el, ...el.querySelectorAll('*')].every(n => !n.clientWidth || n.scrollWidth <= n.clientWidth + 1)""")
        assert submit.evaluate("""el => {
            const style = getComputedStyle(el);
            const luminance = color => color.match(/[0-9.]+/g).slice(0, 3).map(n => n / 255)
                .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
                .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
            const fg = luminance(style.color), bg = luminance(style.backgroundColor);
            return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05) >= 4.5;
        }""")
    dialog.locator("summary").click()
    email.fill("hidden@example.invalid")
    dialog.locator("summary").click()
    expect(email).to_be_disabled()
    submit.click()
    expect(dialog.locator("#feedback-done")).to_be_focused()
    assert submissions == [{"category": "error", "meetingId": MEETING,
                            "message": "オフラインで確認", "turnstileToken": "test-token"}]
    dialog.locator("#feedback-done-close").click()
    expect(trigger).to_be_focused()
    page.close()
    print(f"FeedbackSheet {width}x{height} OK")


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(channel="chrome", headless=True)
        for size in [(1280, 800), (390, 844), (320, 568)]:
            check(chrome, *size)
        chrome.close()
