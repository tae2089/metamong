"""Run the interactive Orders verification with temporary data and an HTTP fixture."""

import json
from contextlib import nullcontext
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import tempfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.parse import parse_qs, urlsplit


class Orders(BaseHTTPRequestHandler):
    served = False

    def do_GET(self):
        request = urlsplit(self.path)
        if request.path != "/orders/detail" or parse_qs(request.query) != {"orderId": ["ORD-0042"]}:
            self.send_error(404)
            return
        body = b'{"status":"shipped"}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        Orders.served = True

    def log_message(self, *_):
        pass


def text(id, value):
    return {"id": id, "component": "Text", "text": value}


def button(id, label, name, context):
    return [
        {"id": id, "component": "Button", "child": id + "_label",
         "action": {"event": {"name": name, "context": context}}},
        text(id + "_label", label),
    ]


def surface(id, children, components):
    return [{
        "version": "1.0",
        "createSurface": {
            "surfaceId": id,
            "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
            "components": [{"id": "root", "component": "Column", "children": children}, *components],
        },
    }]


PERMISSION_PROBE = "printf metamong-permission-probe"
CHAT_PERMISSION_PROBE = "printf x >> permission-marker"


def write_fixture(directory, port, auto_send, chat_permissions):
    config = {
        "orders.getDetail": {
            "url": f"http://127.0.0.1:{port}/orders/detail",
            "query": ["orderId"],
            "result": {
                "type": "object",
                "required": ["status"],
                "properties": {"status": {"type": "string"}},
                "additionalProperties": False,
            },
        },
    }
    config_path = directory / "canvas-api.json"
    config_path.touch(mode=0o600)
    config_path.write_text(json.dumps(config), encoding="utf-8")
    order = {"orderId": "ORD-0042"}
    detail = {
        "surface_id": "live_order_detail", "kind": "a2ui", "display": "panel", "title": "저장된 주문 상세",
        "payload": surface("live_order_detail", ["detail"], [text("detail", "ORD-0042 저장된 주문")]),
    }
    form = {
        "surface_id": "live_order", "kind": "a2ui", "page": "Orders", "title": "주문 검증",
        "payload": surface("live_order", ["submit", "open", "lookup", "result", "agent"], [
            *button("submit", "주문번호 제출", "submit", order),
            *button("open", "저장된 상세 열기", "open", {"surface_id": "live_order_detail"}),
            *button("lookup", "최신 배송 상태 조회", "metamong_api",
                    {"operation": "orders.getDetail", "arguments": order}),
            text("result", {"@path": "/api/results/orders.getDetail/status"}),
            *button("agent", "Agent에게 주문 설명 요청", "metamong_agent",
                    {"action": "explain_order", "arguments": order}),
        ]),
    }
    form["payload"].append({
        "version": "1.0",
        "updateDataModel": {
            "surfaceId": "live_order",
            "path": "/api",
            "value": {"results": {"orders.getDetail": {"status": "조회 전"}}},
        },
    })
    (directory / "orders.json").write_text(
        json.dumps({"render_ui": detail, "request_input": form}, ensure_ascii=False), encoding="utf-8"
    )
    if auto_send or chat_permissions:
        settings_dir = directory / ".claude"
        settings_dir.mkdir()
        bash_rule = "Bash" if chat_permissions else f"Bash({PERMISSION_PROBE})"
        permissions = {"defaultMode": "default", "ask": [bash_rule]}
        (settings_dir / "settings.json").write_text(
            json.dumps({"permissions": permissions}), encoding="utf-8"
        )


def main():
    claude = shutil.which("claude")
    if not claude:
        raise SystemExit("Claude Code CLI가 PATH에 없습니다.")
    auto_send = os.environ.get("METAMONG_LIVE_CANVAS_SEND") == "1"
    chat_permissions = os.environ.get("METAMONG_LIVE_CHAT_PERMISSIONS") == "1"
    fault = os.environ.get("METAMONG_LIVE_HOOK_FAULT", "")
    if fault and (chat_permissions or not auto_send or fault not in {"delay", "omit"}):
        raise SystemExit("METAMONG_LIVE_HOOK_FAULT는 자동 제출 검증에서 delay 또는 omit으로 지정하세요.")
    if fault:
        from verify_live_hooks import hook_relay
    with tempfile.TemporaryDirectory(prefix="metamong-live-") as tmp:
        directory = Path(tmp)
        binary = directory / "Metamong Live Check.app" / "Contents" / "MacOS" / "metamong-live"
        binary.parent.mkdir(parents=True)
        with (binary.parent.parent / "Info.plist").open("wb") as plist:
            plistlib.dump({
                "CFBundleName": "Metamong Live Check",
                "CFBundleIdentifier": "kr.co.doodlin.metamong.livecheck",
                "CFBundleExecutable": binary.name,
                "CFBundlePackageType": "APPL",
            }, plist)
        subprocess.run(["go", "build", "-tags", "production,livecheck", "-o", binary, "."], check=True)
        with ThreadingHTTPServer(("127.0.0.1", 0), Orders) as server:
            write_fixture(directory, server.server_port, auto_send, chat_permissions)
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            agent_step = (
                "터미널 탭의 일반 입력창을 비운 뒤 Agent에게 주문 설명 요청 클릭 → 자동 제출과 응답 확인"
                if auto_send else
                "Agent 요청 복사 → 같은 세션의 일반 입력창에 붙여넣고 Enter → 응답 확인"
            )
            print(
                "새 세션의 터미널에 아래 문장을 입력하세요.\n\n"
                "orders.json을 읽고 render_ui와 request_input 키 아래의 값을 각각 해당 메타몽 MCP 도구에 순서대로 전달해줘. "
                "폼 결과를 받은 뒤 카드 내용은 유지해줘. 이후 [canvas] explain_order 요청을 받으면 ORD-0042 주문을 받았다고 응답해줘.\n\n"
                "폼 제출 → 저장된 상세 열기 → 패널 닫기 → 최신 배송 상태 조회(shipped) → "
                f"{agent_step} 순서로 진행하세요.",
                flush=True,
            )
            if chat_permissions:
                print(
                    "\n대화 탭을 열고 Claude가 입력을 받을 수 있을 때 아래 문장을 입력하세요.\n\n"
                    f"Bash로 `{CHAT_PERMISSION_PROBE}` 한 번만 실행해줘. 거절되면 재시도하지 마.\n\n"
                    "첫 요청은 거절하고, 같은 요청을 다시 보낸 뒤 이번만 허용을 누르세요. "
                    "세 번째 요청은 60초 동안 기다려 카드가 사라지는지 확인하고, 터미널에서 Escape로 취소하세요. "
                    "검증 파일에는 허용한 실행 한 번만 기록되어야 합니다.",
                    flush=True,
                )
            elif auto_send:
                print(
                    "\n자동 제출 뒤 Claude가 응답을 끝내면 터미널에 아래 문장을 입력하세요.\n\n"
                    f"Bash 도구로 `{PERMISSION_PROBE}` 명령만 한 번 실행해줘.\n\n"
                    "Bash 권한 확인 창이 뜨면 선택을 바꾸지 않은 채 Agent에게 주문 설명 요청을 누르세요. "
                    "확인 창과 선택이 유지되고 새 [canvas] 메시지가 없는지 확인하세요. "
                    "확인 창을 관찰하지 못했다면 마지막 질문에 N으로 답하세요.",
                    flush=True,
                )
            if fault:
                after = (
                    "확인 필요로 바뀔 때까지 기다리세요."
                    if fault == "delay" else "확인 창이 떠 있는 동안 완료 상태가 유지되는지 확인하세요."
                )
                print(f"권한 창이 뜨고 세션 상태가 완료인 동안 버튼을 누른 뒤, {after}", flush=True)
            print("끝나면 앱을 닫으세요.", flush=True)
            try:
                env = {**os.environ, "METAMONG_LIVE_CHECK_DIR": tmp}
                relay = hook_relay(directory, claude, fault, PERMISSION_PROBE) if fault else nullcontext()
                with relay as permission_checked:
                    if fault:
                        env["PATH"] = os.pathsep.join([tmp, os.environ.get("PATH", os.defpath)])
                    subprocess.run([binary], env=env, check=True)
                    if fault and not permission_checked.is_set():
                        raise SystemExit("PermissionRequest 훅의 지연 또는 누락을 관찰하지 못했습니다.")
            finally:
                server.shutdown()
                thread.join()
        if not Orders.served or input("위 확인 항목을 모두 검증했나요? [y/N] ").strip().lower() != "y":
            raise SystemExit("Orders 실검증을 완료하지 않았습니다.")
        if chat_permissions:
            marker = directory / "permission-marker"
            if not marker.is_file() or marker.read_text(encoding="ascii") != "x":
                raise SystemExit("권한 카드에서 허용한 실행 한 번만 기록되어야 합니다.")


if __name__ == "__main__":
    main()
