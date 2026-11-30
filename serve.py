"""本機靜態伺服器(只綁 127.0.0.1)。

用法:uv run --python 3.12 python serve.py [port]

與 `python -m http.server` 的差別:
- 固定 .js 的 MIME type(部分 Windows 登錄檔設定會讓 ES module 載入失敗)
- 回應帶 Cache-Control: no-cache,改程式後重新整理就拿到新版
"""

import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".json": "application/json",
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
    }

    def end_headers(self):
        # 每次都向伺服器確認有沒有新版,避免改了程式瀏覽器還用舊檔
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    handler = partial(Handler, directory=str(Path(__file__).parent))
    with ThreadingHTTPServer(("127.0.0.1", port), handler) as server:
        print(f"http://localhost:{port}  (Ctrl+C 結束)")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
