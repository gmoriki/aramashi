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
  remove() { document.querySelector('#feedback-check').replaceChildren(); },
};
"""


def check_layout(dialog):
    assert dialog.evaluate("""el => el.scrollHeight === el.clientHeight &&
        el.getBoundingClientRect().bottom <= innerHeight && el.getBoundingClientRect().top >= 0 &&
        el.getBoundingClientRect().left >= 0 && el.getBoundingClientRect().right <= innerWidth &&
        [el, ...el.querySelectorAll('*')].every(n => !n.clientWidth || n.scrollWidth <= n.clientWidth)""")


def check_contrast(dialog):
    # Composite translucent tag fills over the dialog in dark mode.
    ratios = dialog.evaluate("""async dialog => {
        await Promise.all(dialog.getAnimations({subtree: true}).filter(a =>
            a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
        const rgba = color => color.match(/[0-9.]+/g).map(Number);
        const paper = rgba(getComputedStyle(dialog).backgroundColor);
        const luminance = rgb => rgb.slice(0, 3).map(n => n / 255)
            .map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
            .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
        const ratios = {};
        for (const el of dialog.querySelectorAll(
            'h2, h3, .fb-label, small, #feedback-context, .fb-choices span, #feedback-notice, a, .fb-submit, .fb-btn-primary, .fb-btn-secondary, .fb-done-copy p, .fb-done-stamp, .fb-receipt-row dt, .fb-receipt-row dd, [placeholder]'
        )) {
            if (!el.offsetParent && el !== dialog) continue;
            const style = getComputedStyle(el, el.hasAttribute('placeholder') ? '::placeholder' : null);
            const bg = rgba(getComputedStyle(el).backgroundColor);
            const alpha = bg[3] ?? 1;
            const back = luminance(paper.map((v,i) => v * (1-alpha) + alpha * bg[i]));
            const fore = luminance(rgba(style.color));
            ratios[el.id || el.textContent.trim()] = (Math.max(fore, back)+.05)/(Math.min(fore, back)+.05);
        }
        return ratios;
    }""")
    assert min(ratios.values()) >= 4.5, ratios
    return min(ratios.values())


def check(browser, width, height, theme):
    submissions = []
    scripts = []

    def serve(route):
        url = urlsplit(route.request.url)
        if url.hostname == "challenges.cloudflare.com":
            scripts.append(url.path)
            return route.fulfill(content_type="application/javascript", body=WIDGET)
        if url.hostname != "local.test":
            return route.abort()
        if url.path == "/api/feedback":
            assert route.request.method == "POST"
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
    page.set_default_timeout(8000)
    page.route("**/*", serve)
    page.add_init_script(f"localStorage.setItem('aramashi:prefs:v1',JSON.stringify({{theme:'{theme}',hideIntroModal:true}}))")
    page.goto(f"https://local.test/meetings/{MEETING}/")
    trigger = page.locator("[data-feedback-meeting]").first
    dialog = page.locator("#feedback-sheet")
    dialog.evaluate("el => el.dataset.sitekey = 'offline-test'")
    text = dialog.locator("textarea")
    name = dialog.locator("#feedback-name")
    organization = dialog.locator("#feedback-organization")
    email = dialog.locator("#feedback-email")
    tags = dialog.get_by_role("checkbox")
    selected = dialog.locator('input[name="tags"]:checked')
    like = dialog.locator("input[value=like]")
    request = dialog.locator("input[value=request]")
    chip = dialog.locator("#feedback-context")
    submit = dialog.locator("button[type=submit]")
    assert not scripts
    trigger.click()
    expect(page.locator("html")).to_have_attribute("data-theme", theme)
    expect(dialog).to_have_accessible_name("ご意見箱")
    expect(dialog.locator("#feedback-notice")).to_contain_text("学内の非公開情報や第三者の個人情報")
    expect(dialog.locator("#feedback-check > div")).to_be_visible()
    assert len(scripts) == 1
    page.evaluate("document.fonts.ready")
    for field, label, autocomplete, limit in [
        (name, "お名前", "name", "80"), (organization, "ご所属", "organization", "120"),
        (email, "メールアドレス", "email", "254"),
    ]:
        expect(field).to_be_visible()
        expect(field).to_have_accessible_name(label + " 任意")
        expect(field).to_have_attribute("maxlength", limit)
        expect(field).to_have_attribute("autocomplete", autocomplete)
        assert not field.evaluate("el => el.required")
    assert (name.bounding_box()["y"] == organization.bounding_box()["y"]) == (width >= 480)
    assert organization.bounding_box()["y"] < email.bounding_box()["y"] < chip.bounding_box()["y"]
    expect(submit).to_be_disabled()
    expect(dialog.locator("#feedback-count")).to_have_text("0 / 1,000")
    expect(chip).to_contain_text(MEETING)
    expect(selected).to_have_count(0)
    expect(tags).to_have_count(5)
    neutral = text.get_attribute("placeholder")
    assert neutral.startswith("よかった点")
    expect(dialog.locator("#feedback-close")).to_be_focused()
    for field in (name, organization, email, chip, like):
        page.keyboard.press("Tab")
        expect(field).to_be_focused()
    page.keyboard.press("Space")
    expect(like).to_be_checked()
    assert "役に立った" in text.get_attribute("placeholder")
    check_layout(dialog)
    contrast = check_contrast(dialog)
    request.check()
    expect(selected).to_have_count(2)
    assert "選んだタグ" in text.get_attribute("placeholder")
    like.uncheck()
    assert "会議体やテーマ" in text.get_attribute("placeholder")
    request.uncheck()
    expect(text).to_have_attribute("placeholder", neutral)
    for i, label in enumerate(["#いいね", "#会議・テーマ要望", "#使い勝手", "#誤り・不足", "#その他"]):
        tag = tags.nth(i)
        expect(tag).to_have_accessible_name(label)
        tag.check()
        assert text.get_attribute("placeholder") != neutral
        tag.uncheck()
        expect(text).to_have_attribute("placeholder", neutral)
    text.fill("文字を選択して背景まで移動")
    expect(submit).to_be_enabled()
    text.scroll_into_view_if_needed()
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
    name.fill("テスト太郎")
    organization.fill("架空大学")
    email.fill("test@example.invalid")
    like.check()
    page.mouse.click(2, 2)
    expect(dialog).to_be_hidden()
    for field in (name, organization, email, text):
        expect(field).to_have_value("")
    trigger.click()
    expect(selected).to_have_count(0)
    expect(chip).to_be_visible()
    assert dialog.locator("form").evaluate("el => el.scrollTop") == 0
    text.fill("   ")
    expect(submit).to_be_disabled()
    text.fill("オフラインで確認")
    expect(submit).to_be_enabled()
    submit.hover()
    check_layout(dialog)
    contrast = min(contrast, check_contrast(dialog))
    submit.click()
    expect(dialog.locator("#feedback-done")).to_be_focused()
    expect(dialog.locator("#feedback-done h3")).to_contain_text("ありがとうございます")
    expect(dialog.locator("#feedback-done-context")).to_contain_text(MEETING)
    check_layout(dialog)
    contrast = min(contrast, check_contrast(dialog))
    assert submissions == [{"tags": [], "meetingId": MEETING,
                            "message": "オフラインで確認", "turnstileToken": "test-token"}]
    dialog.locator("#feedback-done-close").click()
    expect(trigger).to_be_focused()
    page.goto("https://local.test/themes/ax-generative-ai/")
    dialog.evaluate("el => el.dataset.sitekey = 'offline-test'")
    page.locator("[data-feedback-theme]").first.click()
    expect(chip).to_contain_text("対象：ax-generative-ai")
    expect(selected).to_have_count(0)
    name.fill(" テスト太郎 ")
    organization.fill("架空大学　")
    email.fill("test@example.invalid")
    text.fill("テーマについて")
    request.check()
    like.check()
    expect(text).to_have_value("テーマについて")
    submit.click()
    expect(dialog.locator("#feedback-done")).to_be_focused()
    expect(dialog.locator("#feedback-done-note")).to_contain_text("お返事")
    expect(dialog.locator("#feedback-done-tags")).to_contain_text("#いいね")
    check_layout(dialog)
    contrast = min(contrast, check_contrast(dialog))
    assert submissions[-1] == {"tags": ["like", "request"], "themeSlug": "ax-generative-ai",
                               "message": "テーマについて", "email": "test@example.invalid",
                               "name": "テスト太郎", "organization": "架空大学", "turnstileToken": "test-token"}
    dialog.locator("#feedback-done-close").click()
    expect(dialog).to_be_hidden()
    page.keyboard.press("Control+k")
    page.locator("#global-cmd-input").fill("no-results-feedback-test-98765")
    page.locator('[data-feedback="search"]').click()
    expect(chip).to_be_hidden()
    for field in (name, organization, email, text):
        expect(field).to_have_value("")
    expect(selected).to_have_count(1)
    expect(request).to_be_checked()
    assert "検索語は自動送信されません" in text.get_attribute("placeholder")
    request.uncheck()
    expect(text).to_have_attribute("placeholder", neutral)
    request.check()
    text.fill("会議の要望")
    submit.click()
    expect(dialog.locator("#feedback-done")).to_be_focused()
    assert submissions[-1] == {"tags": ["request"], "message": "会議の要望", "turnstileToken": "test-token"}
    page.keyboard.press("Escape")
    expect(dialog).to_be_hidden()
    expect(page.locator("#global-cmd-input")).to_be_visible()
    assert len(scripts) == 2
    page.close()
    print(f"FeedbackSheet {width}x{height} {theme} OK (minimum contrast {contrast:.2f}:1)", flush=True)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        chrome = playwright.chromium.launch(channel="chrome", headless=True)
        for size in [(1280, 800), (480, 800), (390, 844), (320, 568)]:
            for theme in ("light", "dark"):
                check(chrome, *size, theme)
        chrome.close()
