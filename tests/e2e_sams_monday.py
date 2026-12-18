# Opt-in browser flow for Sam's Monday. Serve judge-demo on 127.0.0.1:8811 (python3 -m http.server 8811), then run.
import asyncio
import os
from pathlib import Path
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        chrome = os.environ.get("SAM_CHROME", "/usr/bin/google-chrome")
        shots = Path(os.environ.get("SAM_SHOTS", "/tmp"))
        b = await p.chromium.launch(executable_path=chrome, chromium_sandbox=os.environ.get("SAM_SANDBOX") == "1")
        errs=[]
        for loc in ["en", "pt-BR", "es", "zh-Hans"]:
            pg = await b.new_page(locale="en-US", viewport={"width": 1280, "height": 1000})
            pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
            pg.on("console", lambda m: errs.append(f"{m.type}: {m.text}") if m.type=="error" else None)
            await pg.goto("http://127.0.0.1:8811/index.html#sams-monday")
            await pg.wait_for_selector(".sm-card--hero")
            if loc!="en":
                await pg.select_option("#lang-select", loc)
                await pg.wait_for_timeout(300)
            assert await pg.input_value("#lang-select") == loc
            # Complete the first three tasks, then decide.
            for key in ["call","pack","check"]:
                await pg.click(f'section[data-card="{key}"] .sm-btn')
            await pg.click('.sm-tile[data-opt="1"]')
            await pg.click('section[data-card="decide"] .sm-action .sm-btn')
            await pg.wait_for_selector(".sm-closedwrap:not([hidden])", timeout=5000)
            assert await pg.is_visible(".sm-record"), "the SCO record shows without a click"
            assert await pg.locator(".sm-after .sm-aiblock").count() == 1, "option 1 shows the message for the waiting stores"
            await pg.wait_for_timeout(1500)
            title = await pg.text_content("#rp-sam-title")
            prog = await pg.text_content(".sm-progress__text")
            rec = await pg.text_content(".sm-record")
            print(loc, "|", title, "|", prog.strip(), "|", rec[:160])
            el = await pg.query_selector("#sams-monday")
            await el.screenshot(path=shots / f"sam-done-{loc}.png")
            await pg.close()
        # option 2 + undo + reduced motion + 320px
        pg = await b.new_page(viewport={"width": 320, "height": 800}, reduced_motion="reduce")
        pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
        await pg.goto("http://127.0.0.1:8811/index.html#sams-monday")
        await pg.wait_for_selector(".sm-card--hero")
        sw = await pg.evaluate("document.documentElement.scrollWidth")
        assert sw <= 320, f"horizontal overflow: {sw}"
        await pg.click('section[data-card="call"] .sm-btn'); await pg.click('section[data-card="call"] .sm-done .sm-link')
        await pg.click('.sm-tile[data-opt="2"]'); await pg.click('section[data-card="decide"] .sm-action .sm-btn')
        await pg.wait_for_selector(".sm-closedwrap:not([hidden])")
        for marker in (".sm-closed .sm-check path", ".sm-pal__strike"):
            style = await pg.locator(marker).first.evaluate(
                "el => [getComputedStyle(el).animationName, parseFloat(getComputedStyle(el).strokeDashoffset)]")
            assert style == ["none", 0], (marker, style)
        assert await pg.locator(".sm-after .sm-aiblock").count() == 0, "option 2: no store waits, no message"
        print("320px scrollWidth", sw, "| after undo progress:", (await pg.text_content(".sm-progress__n")), "|", await pg.text_content(".sm-closed__title"))
        await pg.close()
        await live_cases(b, errs)
        await b.close()
        assert not errs, errs
        print("no errors")


async def live_cases(b, errs):
    """Sol 17/12 15h53: in live mode the page showed any closed issue as Sam's decision and offered a decision while
    SCO was opening or failed. Each case is served as /api/sam/shortage to the judge page switched to live mode."""
    import json, copy
    run = json.loads((Path(__file__).parent / "fixtures" / "sam" / "decided-1.json").read_text())
    def body(kind):
        issue = copy.deepcopy(run["issue"])
        if kind == "wrong-uid": issue["uid"] = "SYNTHETIC-OTHER-ISSUE"
        if kind == "other-valid-uid": issue["uid"] = "IS50-SHORTAGE-5c14d8c0675a2ffabe682c"
        if kind == "other-open": issue.update(uid="IS50-SHORTAGE-5c14d8c0675a2ffabe682c", status="open", resolutionUser="", resolutionNote="")
        if kind == "wrong-note": issue["resolutionNote"] = "Option 1: UNVERIFIED"
        if kind == "wrong-author": issue["resolutionUser"] = "SYNTHETIC"
        if kind == "open": issue.update(status="open", resolutionUser="", resolutionNote="")
        if kind == "opening": return 202, {"status": "shortage_opening"}
        if kind == "failed": return 503, {"status": "shortage_open_failed", "reason": "SCO analysis failed: boom"}
        return 200, {"status": "ok", "issue": issue, "facts": run["facts"], "scenarios": run["scenarios"]}
    expect = {"previous": "closed", "wrong-uid": "warn", "other-valid-uid": "warn", "other-open": "warn",
              "wrong-note": "warn", "wrong-author": "warn",
              "opening": "wait", "failed": "warn", "open": "offer"}
    for kind, want in expect.items():
        pg = await b.new_page(locale="en-US", viewport={"width": 390, "height": 844}, reduced_motion="reduce")
        pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
        code, payload = body(kind)
        async def index(route):
            r = await route.fetch()
            html = (await r.text()).replace('data-source="./receipts/sam-monday.json"', 'data-source="./receipts/sam-monday.json" data-live="true"')
            await route.fulfill(response=r, body=html)
        await pg.route("**/index.html*", index)
        await pg.route("**/api/sam/shortage", lambda route: route.fulfill(status=code, content_type="application/json", body=json.dumps(payload)))
        posts = []
        await pg.route("**/api/sam/shortage/decide", lambda route: posts.append(1) or route.abort())
        await pg.goto("http://127.0.0.1:8811/index.html#sams-monday")
        await pg.wait_for_selector(".sm-card--hero")
        closed = await pg.is_visible(".sm-closedwrap")
        gate = await pg.get_attribute(".sm-gate", "class") if await pg.is_visible(".sm-gate") else ""
        offered = False
        if not closed:
            await pg.click('.sm-tile[data-opt="1"]')
            offered = await pg.is_visible('section[data-card="decide"] .sm-action .sm-btn')
        got = "closed" if closed else "offer" if offered else "wait" if "is-wait" in gate else "warn" if "is-warn" in gate else "none"
        meta = await pg.text_content(".sm-closed__meta") if closed else ""
        print("live", kind, "->", got, "|", meta.strip()[:60])
        assert got == want, (kind, got, want)
        assert not posts, "no decision was sent"
        if kind == "previous":
            assert "before this visit" in meta, meta
        await pg.close()
asyncio.run(main())
