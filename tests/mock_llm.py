"""假的 OpenAI 相容端點,用來在沒有真實模型時測試 AI 撰寫流程與錯誤處理。

用法:uv run --python 3.12 python tests/mock_llm.py [port]
Base URL 填 http://localhost:4000/v1,API Key 隨意,Model 決定行為:

  mock          依收到的步驟編號回傳 JSON
  mock-fenced   同上,但包在 ```json 區塊裡
  mock-partial  少回一步
  mock-bad      回傳不是 JSON 的文字
  mock-401      回 401,並在錯誤訊息裡回吐 key(測遮蔽)
  mock-slow     60 秒後才回應(測逾時與取消)
  mock-nocors   回應不帶 CORS header
  mock-html     回傳非 JSON
"""

import json
import re
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


def draft(model: str, messages: list) -> str:
    parts = messages[-1]["content"]
    texts = [p["text"] for p in parts if p["type"] in ("text", "input_text")]
    images = []
    for p in parts:
        if p["type"] == "image_url":
            images.append(p["image_url"]["url"])
        elif p["type"] == "input_image":
            images.append(p["image_url"])
    numbers = [int(m.group(1)) for t in texts if (m := re.match(r"第 (\d+) 步", t))]
    if len(numbers) != len(images) or not all(u.startswith("data:image/jpeg;base64,") for u in images):
        return "收到的圖片與步驟不一致"
    if model == "mock-partial":
        numbers = numbers[:-1]
    if model == "mock-bad":
        return "抱歉,我無法處理"
    notes = {int(m.group(1)): m.group(2) for t in texts if (m := re.match(r"第 (\d+) 步,操作者備註:(.*)", t))}
    text = json.dumps(
        {
            "title": "示範流程(mock)",
            "summary": "由假模型產生。",
            "steps": [{"n": n, "title": f"步驟標題 {n}", "description": notes.get(n, "待確認")} for n in numbers],
        },
        ensure_ascii=False,
    )
    return f"```json\n{text}\n```" if model == "mock-fenced" else text


class Handler(BaseHTTPRequestHandler):
    def send(self, status: int, body: str, cors: bool = True, content_type: str = "application/json"):
        data = body.encode()
        self.send_response(status)
        if cors:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Headers", "authorization, content-type")
        self.send_header("Content-Type", content_type + "; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send(204, "")

    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        model = request.get("model", "mock")
        try:
            if model == "mock-401":
                key = self.headers.get("Authorization", "").removeprefix("Bearer ")
                self.send(401, json.dumps({"error": {"message": f"Invalid key. Received={key}"}}))
            elif model == "mock-html":
                self.send(200, "<html>not an api</html>", content_type="text/html")
            else:
                if model == "mock-slow":
                    time.sleep(60)
                responses = self.path.endswith("/responses")
                text = draft(model, request["input" if responses else "messages"])
                if responses:
                    body = {"status": "completed", "output": [{"type": "message", "content": [{"type": "output_text", "text": text}]}]}
                else:
                    body = {"choices": [{"message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]}
                self.send(200, json.dumps(body, ensure_ascii=False), cors=model != "mock-nocors")
        except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError):
            pass  # 瀏覽器端中止


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 4000
    with ThreadingHTTPServer(("127.0.0.1", port), Handler) as server:
        print(f"mock LLM: http://localhost:{port}/v1")
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
