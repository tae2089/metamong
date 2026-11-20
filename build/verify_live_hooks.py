"""Relay the verification session's HTTP hooks with a delayed or omitted delivery."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
from queue import Queue
import shlex
import sys
from threading import Event, Thread
from time import monotonic
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

DELAY_SECONDS = 25


def wrap_claude():
    claude, relay, target, *args = sys.argv[1:]
    settings = Path(args[args.index("--settings") + 1])
    data = json.loads(settings.read_text(encoding="utf-8"))
    original = data["hooks"]["UserPromptSubmit"][0]["hooks"][0]["url"]
    Path(target).write_text(str(urlsplit(original).port), encoding="ascii")
    for groups in data["hooks"].values():
        for group in groups:
            for hook in group["hooks"]:
                endpoint = urlsplit(hook["url"])
                hook["url"] = f"{relay}{endpoint.path}"
    settings.write_text(json.dumps(data), encoding="utf-8")
    os.execv(claude, [claude, *args])


@contextmanager
def hook_relay(directory, claude, fault, probe):
    target = directory / ".hook-target"
    probing = Event()
    permission_checked = Event()
    stopped = Event()
    delayed = Queue()

    def forward(request, event, delayed_delivery=False):
        try:
            with urlopen(request, timeout=3) as response:
                if delayed_delivery:
                    print(f"hook delivered: {event} ({response.status})", flush=True)
                    if event == "PermissionRequest" and response.status == 204:
                        permission_checked.set()
                return response.status
        except URLError:
            print(f"hook delivery failed: {event}", flush=True)
            return 502

    def deliver_delayed():
        while (entry := delayed.get()) is not None:
            deadline, request, event = entry
            if stopped.wait(max(0, deadline - monotonic())):
                return
            forward(request, event, delayed_delivery=True)

    class Hooks(BaseHTTPRequestHandler):
        def do_POST(self):
            parts = self.path.split("/")
            if len(parts) != 3 or parts[1] != "hooks" or not target.is_file():
                self.send_error(404)
                return
            authorization = self.headers.get("Authorization")
            length = self.headers.get("Content-Length", "")
            if not authorization or not length.isdecimal() or int(length) > 1_048_576:
                self.send_error(400)
                return
            port = target.read_text(encoding="ascii")
            event = parts[2]
            body = self.rfile.read(int(length))
            request = Request(
                f"http://127.0.0.1:{port}/hooks/{event}", data=body,
                headers={
                    "Authorization": authorization,
                    "Content-Type": "application/json",
                },
            )
            if event == "UserPromptSubmit" and probe in json.loads(body).get("prompt", ""):
                probing.set()
            if not probing.is_set():
                self.send_response(forward(request, event))
            else:
                if fault == "delay":
                    delayed.put((monotonic() + DELAY_SECONDS, request, event))
                elif event == "PermissionRequest":
                    permission_checked.set()
                print(f"hook {fault}: {event}", flush=True)
                self.send_response(200)
            self.end_headers()

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Hooks) as relay:
        wrapper = directory / "claude"
        command = [sys.executable, str(Path(__file__).resolve()),
                   claude, f"http://127.0.0.1:{relay.server_port}", str(target)]
        wrapper.write_text(f'#!/bin/sh\nexec {shlex.join(command)} "$@"\n', encoding="utf-8")
        wrapper.chmod(0o700)
        thread = Thread(target=relay.serve_forever, daemon=True)
        worker = Thread(target=deliver_delayed, daemon=True)
        thread.start()
        if fault == "delay":
            worker.start()
        try:
            yield permission_checked
        finally:
            relay.shutdown()
            thread.join()
            if fault == "delay":
                stopped.set()
                delayed.put(None)
                worker.join()


if __name__ == "__main__":
    wrap_claude()
