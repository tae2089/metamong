# 피처맵

화면에서 기능을 찾아 재현할 때 쓰는 문서다. 메타몽은 `pi --mode rpc`와 내장 Pi Extension(`metamong.mjs`)을 통해 채팅과 캔버스를 연결한다.

## 채팅 스트리밍과 세션 제어

- 새 세션을 열면 `pi --mode rpc` 자식 프로세스가 시작되고, 왼쪽 채팅창과 오른쪽 캔버스가 표시된다.
- 메시지를 보내면 `prompt` RPC 명령이 전달되고 `message_update`(`text_delta`, `thinking_delta`)와 `tool_execution_*` 이벤트가 실시간으로 채팅창에 표시된다.
- 응답 중에는 **Steer**(끼워 넣기)와 **Stop**(`abort`)을 사용할 수 있다.
- `/compact`, `/clear`, `/fork` 슬래시 명령, `@` 파일 멘션, 파일 첨부를 지원한다.
- 근거: [채팅 단위 테스트](../frontend/src/chat/metamong-chat.test.ts) · [Go 컨트롤러 테스트](../internal/desktop/desktop_test.go) · [세션 E2E](../frontend/e2e/session.spec.ts)

## 멀티 프로바이더 모델 · 추론 수준 · 권한 모드

- 채팅 입력창 아래 모델 버튼에서 Pi가 보고한 사용 가능한 모델 목록(`AvailableModels`)과 추론 수준(`off`~`max`), 권한 모드(`auto`/`manual`/`plan`)를 바꿀 수 있다.
- 권한 모드가 `manual`일 때 `bash`, `edit`, `write` 호출은 Pi Extension의 `tool_call` 훅과 RPC `extension_ui_request`를 거쳐 채팅창의 권한 확인 카드로 표시된다.
- 근거: [RPC 클라이언트 테스트](../internal/pirpc/client_test.go) · [채팅 단위 테스트](../frontend/src/chat/metamong-chat.test.ts)

## 캔버스 렌더링, 폼, 직접 요청

- Agent가 `render_ui`를 호출하면 내장 Extension이 루프백 HTTP `POST /api/render_ui`를 호출해 A2UI v1.0 화면 또는 Vega-Lite 차트를 12칸 그리드·멀티 페이지·세부 패널에 그린다.
- Agent가 `request_input`을 호출하면 A2UI 폼 카드가 표시되고 사용자가 제출/취소할 때까지 대기한다.
- 캔버스 카드의 `metamong_agent` 버튼을 누르면 `SessionService.Send`를 통해 같은 Pi 세션에 직접 전달된다.
- 근거: [Tool API 테스트](../internal/toolapi/server_test.go) · [세션 테스트](../frontend/src/views/metamong-session.test.ts) · [폼 E2E](../frontend/e2e/form.spec.ts) · [차트 E2E](../frontend/e2e/chart.spec.ts) · [A2UI E2E](../frontend/e2e/a2ui.spec.ts)
