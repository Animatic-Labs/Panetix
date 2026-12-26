"""Run with Python, Playwright and TEST_BROWSER. No Django or external requests."""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"


def check(browser, url):
    page = browser.new_page(reduced_motion="reduce", viewport={"width": 375, "height": 720})
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""{
        window.early = document.createElement("panetix-player");
        early.controls = false;
        early.loop = true;
    }""")
    page.on("request", lambda request: requests.append(request.url))
    page.set_default_timeout(30000)
    page.context.set_offline(url.startswith("file:"))
    page.goto(url)
    page.wait_for_function("document.querySelector('panetix-player').ready")
    page.add_style_tag(content="button, img { display:none !important }")
    page.wait_for_function("""() => {
        const root = document.querySelector("panetix-player").shadowRoot;
        return root.styleSheets.length === 2;
    }""")
    requests.clear()
    page.evaluate((ROOT / "tests" / "browser_player.js").read_text(encoding="utf-8"))
    assert not errors, errors
    assert not [r for r in requests if r.startswith(("http:", "https:")) and not r.endswith("favicon.png")], requests
    page.close()
    print("OK", url)


if __name__ == "__main__":
    handler = partial(SimpleHTTPRequestHandler, directory=str(WEB))
    with sync_playwright() as pw, ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        channel = os.environ.get("TEST_BROWSER", "chrome")
        browser = pw.firefox.launch() if channel == "firefox" else pw.chromium.launch(channel=channel)
        print(channel, browser.version, flush=True)
        try:
            check(browser, (WEB / "index.html").as_uri())
            check(browser, f"http://127.0.0.1:{server.server_port}/index.html")
        finally:
            browser.close()
            server.shutdown()
