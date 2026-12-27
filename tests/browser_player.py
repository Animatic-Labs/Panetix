"""Test the standalone player with Playwright and TEST_BROWSER."""
import os
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import urljoin

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
ASSETS = (
    "favicon.png",
    "play.png",
    "pause.png",
    "player.css",
    "vendor/bootstrap.min.css",
)


def unexpected_requests(url, requests):
    allowed = {urljoin(url, path) for path in ASSETS}
    return [
        (request.method, request.url)
        for request in requests
        if request.url.startswith(("http:", "https:"))
        and (request.method != "GET" or request.url not in allowed)
    ]


def check(browser, url):
    page = browser.new_page(
        reduced_motion="reduce",
        viewport={"width": 375, "height": 720},
    )
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""{
        window.early = document.createElement("panetix-player");
        early.controls = false;
        early.loop = true;
    }""")
    page.on("request", requests.append)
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
    scenario = ROOT / "tests" / "browser_player.js"
    page.evaluate(scenario.read_text(encoding="utf-8"))
    assert not errors, errors
    unexpected = unexpected_requests(url, requests)
    assert not unexpected, unexpected
    page.close()
    print("OK", url)


if __name__ == "__main__":
    handler = partial(SimpleHTTPRequestHandler, directory=str(WEB))
    with sync_playwright() as pw, ThreadingHTTPServer(
        ("127.0.0.1", 0), handler
    ) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        channel = os.environ.get("TEST_BROWSER", "chrome")
        if channel == "firefox":
            browser = pw.firefox.launch()
        else:
            browser = pw.chromium.launch(channel=channel)
        print(channel, browser.version, flush=True)
        try:
            check(browser, (WEB / "index.html").as_uri())
            check(browser, f"http://127.0.0.1:{server.server_port}/index.html")
        finally:
            browser.close()
            server.shutdown()
