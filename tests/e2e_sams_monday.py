# Opt-in browser flow for Sam's Monday. Serve judge-demo on 127.0.0.1:8811 (python3 -m http.server 8811), then run.
import asyncio
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        errs=[]
        for loc in ["en","pt-BR"]:
            pg = await b.new_page(viewport={"width": 1280, "height": 1000})
            pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
            pg.on("console", lambda m: errs.append(f"{m.type}: {m.text}") if m.type=="error" else None)
            await pg.goto("http://127.0.0.1:8811/index.html#sams-monday")
            await pg.wait_for_selector(".sm-card--hero")
            if loc!="en":
                await pg.select_option("#lang-select", loc)
                await pg.wait_for_timeout(300)
            # keyboard path: Done x3 then decide
            for key in ["call","pack","check"]:
                await pg.click(f'section[data-card="{key}"] .sm-btn')
            await pg.click('.sm-tile[data-opt="1"]')
            await pg.click('section[data-card="decide"] .sm-action .sm-btn')
            await pg.wait_for_selector(".sm-closed:not([hidden])", timeout=5000)
            await pg.click(".sm-closed .sm-link")
            await pg.wait_for_timeout(1500)
            title = await pg.text_content("#rp-sam-title")
            prog = await pg.text_content(".sm-progress__text")
            rec = await pg.text_content(".sm-record")
            print(loc, "|", title, "|", prog.strip(), "|", rec[:160])
            el = await pg.query_selector("#sams-monday")
            await el.screenshot(path=f"/tmp/sam-done-{loc}.png")
            await pg.close()
        # option 2 + undo + reduced motion + 320px
        pg = await b.new_page(viewport={"width": 320, "height": 800}, reduced_motion="reduce")
        pg.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
        await pg.goto("http://127.0.0.1:8811/index.html#sams-monday")
        await pg.wait_for_selector(".sm-card--hero")
        sw = await pg.evaluate("document.documentElement.scrollWidth")
        await pg.click('section[data-card="call"] .sm-btn'); await pg.click('section[data-card="call"] .sm-done .sm-link')
        await pg.click('.sm-tile[data-opt="2"]'); await pg.click('section[data-card="decide"] .sm-action .sm-btn')
        await pg.wait_for_selector(".sm-closed:not([hidden])")
        print("320px scrollWidth", sw, "| after undo progress:", (await pg.text_content(".sm-progress__n")), "|", await pg.text_content(".sm-closed__title"))
        await pg.close(); await b.close()
        print("\n".join(errs) or "no errors")
asyncio.run(main())
