"""Local newsroom preview and hourly collection while the server is running."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import http.client
from threading import Event, Lock, Thread

from article_worker import drafts, work
import planning_worker as planning
from watch import ROOT, load_json, next_check, now, read_journal, run

CHECKING = Lock()
STOP = Event()
last_error = None


def check():
    global last_error
    if not CHECKING.acquire(blocking=False):
        return False
    try:
        run()
        last_error = None
    except Exception:
        logging.exception("Source collection failed")
        last_error = "수집 기록을 처리하지 못했습니다. 서버 로그를 확인해 주세요."
    finally:
        CHECKING.release()
    return True


def schedule():
    target = next_check(now())
    while not STOP.is_set():
        seconds = (target - now()).total_seconds()
        if seconds > 0:
            STOP.wait(min(seconds, 30))
        else:
            check()
            target = next_check(now())


class Newsroom(SimpleHTTPRequestHandler):
    def send_json(self, data, status=200):
        payload = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def admin_path(self):
        path = self.path.split("?", 1)[0]
        return path in ("/admin", "/admin-api") or path.startswith(("/admin/", "/admin-api/"))

    def editor_proxy(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self.send_error(400)
            return
        if not 0 <= length <= 8 * 1024 * 1024:
            self.send_json({"error": "요청 크기가 너무 큽니다."}, 413)
            return
        headers = {key: self.headers[key] for key in
                   ("Content-Type", "Cookie", "Origin", "X-Newsroom-Editor") if key in self.headers}
        forwarded = self.headers.get("X-Forwarded-Host")
        protocol = self.headers.get("X-Forwarded-Proto", "http").split(",")[0].strip()
        host = (forwarded or self.headers.get("Host", "127.0.0.1:8080")).split(",")[0].strip()
        headers["X-Editor-Origin"] = f"{protocol}://{host}"
        upstream = http.client.HTTPConnection("127.0.0.1", 8081, timeout=35)
        try:
            body = self.rfile.read(length) if length else None
            upstream.request(self.command, self.path, body=body, headers=headers)
            response = upstream.getresponse()
            payload = response.read()
            self.send_response(response.status)
            for key, value in response.getheaders():
                if key.lower() not in {"content-length", "transfer-encoding", "connection", "date"}:
                    self.send_header(key, value)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(payload)
        except (OSError, http.client.HTTPException):
            self.send_json({"error": "관리자 편집기에 연결할 수 없습니다."}, 503)
        finally:
            upstream.close()

    def do_HEAD(self):
        if self.admin_path():
            self.editor_proxy()
        else:
            super().do_HEAD()

    def translate_path(self, path):
        translated = super().translate_path(path)
        legacy = ROOT / "web" / "card-news"
        if legacy == ROOT.joinpath(translated) or legacy in ROOT.joinpath(translated).parents:
            return str(ROOT / "web" / ".unavailable")
        return translated

    def do_GET(self):
        if self.admin_path():
            self.editor_proxy()
            return
        if self.path.split("?", 1)[0] in ("/card-news", "/card-news/"):
            self.send_response(302)
            self.send_header("Location", "/admin")
            self.end_headers()
            return
        if self.path == "/api/planning":
            self.send_json(planning.listing())
            return
        if self.path.startswith("/planning-image/"):
            image_id = self.path.removeprefix("/planning-image/").removesuffix(".png")
            if planning.ID.fullmatch(image_id):
                path = planning.PLANNING / image_id / "chart.png"
                if path.is_file():
                    body = path.read_bytes()
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
            self.send_error(404)
            return
        if self.path == "/api/article-drafts":
            self.send_json({"drafts": drafts()})
            return
        if self.path != "/api/newsroom":
            super().do_GET()
            return
        try:
            state = load_json(ROOT / "state.json", {"sources": {}})
            for entry in state["sources"].values():
                entry.pop("seen", None)
            state.update(
                next_check=next_check(now()).isoformat(),
                recent=list(reversed(read_journal(ROOT / "new-items.jsonl")[-100:])),
                verification=load_json(ROOT / "verification.json", None),
                error=last_error,
            )
            self.send_json(state)
        except (OSError, ValueError):
            self.send_json({"error": "수집 기록을 읽을 수 없습니다."}, 503)

    def do_PUT(self):
        if self.admin_path():
            self.editor_proxy()
        else:
            self.send_error(404)

    do_DELETE = do_PUT

    def do_POST(self):
        if self.admin_path():
            self.editor_proxy()
            return
        if self.path.startswith("/api/planning/"):
            if self.headers.get("Content-Type") != "application/json":
                self.send_json({"error": "지원하지 않는 요청입니다."}, 415)
                return
            job = planning.enqueue(self.path.removeprefix("/api/planning/"))
            if job is None:
                self.send_json({"error": "초안을 찾을 수 없습니다."}, 404)
            else:
                self.send_json(job, 202)
            return
        if self.path != "/api/check":
            self.send_error(404)
            return
        if self.headers.get("Content-Type") != "application/json":
            self.send_json({"error": "지원하지 않는 요청입니다."}, 415)
            return
        if not check():
            self.send_json({"error": "이미 확인 중입니다."}, 409)
            return
        self.send_json({"error": last_error}, 503 if last_error else 200)


if __name__ == "__main__":
    handler = partial(Newsroom, directory=str(ROOT / "web"))
    with ThreadingHTTPServer(("0.0.0.0", 8080), handler) as server:
        Thread(target=schedule, daemon=True).start()
        Thread(target=work, args=(STOP,), daemon=True).start()
        Thread(target=planning.work, args=(STOP,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            STOP.set()
