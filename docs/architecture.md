# 아키텍처

제품 동작은 [`spec.md`](spec.md) §4가 기준이다. 이 문서는 Pi RPC 기반 코드 구조와 경계 규칙을 정한다.

## 1. 패키지 지도

| 경로 | 책임 | 상태 |
| --- | --- | --- |
| `main.go` | Wails 앱 조립. 서비스 생성, 바인딩, 창 생성, 이벤트 등록, 앱 종료 연결 | 있음 |
| `internal/surface` | Surface 값 타입, 검증(`Validate`), 메모리 저장소(`Store`) | 있음 |
| `internal/canvas` | 저장소와 프론트엔드 연결. 읽기 전용 `Service`, 변경용 `Renderer`, 등록 읽기 API `API` | 있음 |
| `internal/mod` | 선언형 Mod 저장소(`~/.config/metamong/mods`), A2UI/Vega-Lite 데이터 주입(`InjectData`), 백엔드 주기 폴링(`Manager`), 바인딩용 `Service` | 있음 |
| `internal/pirpc` | `pi --mode rpc` 자식 프로세스 수명 및 stdin/stdout LF-기반 JSONL RPC 클라이언트 | 있음 |
| `internal/toolapi` | 루프백 HTTP 도구 서버 (`POST /api/render_ui`, `POST /api/request_input`), 상수 시간 Bearer 토큰 인증, `Inputs` 대기·취소 관리 | 있음 |
| `internal/pisession` | 세션 수명. `pirpc.Client` + `toolapi` + `go:embed` 내장 Pi Extension(`ext/metamong.mjs`) 조립, 세션 상태(`idle`/`working`/`blocked`/`done`/`exited`) 관리 | 있음 |
| `internal/uierr` | 사용자에게 보이는 바인딩 에러의 코드와 값(`Error`, `Cause`) | 있음 |
| `internal/workdir` | Agent 작업 폴더 `~/.metamong` 준비와 검사 | 있음 |
| `internal/sessionstore` | 세션 저장 파일의 읽기 · 쓰기 · 지우기와 폴더 검사 | 있음 |
| `internal/desktop` | 앱과 Pi 세션 연결. 여러 세션(탭)의 시작 · 다시 열기 · 종료(`Controller`), 실시간 스트리밍 채팅 상태(`chatState`), 권한 요청, 바인딩용 `SessionService` · `NotificationService` | 있음 |
| `frontend/src` | Lit 컴포넌트 (`metamong-app`, `metamong-session`, `metamong-chat`, `metamong-canvas`, A2UI · Vega-Lite 렌더러) | 있음 |

## 2. 데이터 흐름

### 렌더링 (`render_ui`)

```
pi --mode rpc (child) + embedded metamong.mjs
  -> HTTP POST 127.0.0.1:<port>/api/render_ui  (Bearer token)
  -> toolapi: token check, body limit (8 MiB), input decode
  -> canvas.Renderer.Render(surface)
       -> surface.Store.Upsert
       -> Emitter.Emit("surface:changed", stored surface)
  -> frontend: surface:changed listener -> card create/update
  <- JSON {surface_id, status}
```

### 입력 요청 (`request_input`)

```
pi + metamong.mjs -> POST /api/request_input -> Renderer로 폼 표시 (input: waiting)
  -> toolapi.Inputs에 (surface_id, revision) 등록 후 대기
  -> frontend form:submit / form:cancel -> desktop.Controller -> Inputs.Submit / Cancel
  -> InputNotifier.InputClosed -> Store.CloseInput -> input:closed 이벤트
  <- JSON {status, values}
```

### 채팅 스트리밍 및 권한 확인

```
frontend SessionService.Send/Steer/Interrupt -> pisession -> pirpc stdin JSONL
pi stdout JSONL -> pirpc.Client -> pisession.Session -> desktop.Controller
  - message_start / message_update / message_end / tool_execution_* -> chat:messages
  - extension_ui_request (tool_call permission) -> permission:changed -> frontend 권한 카드
  - frontend SessionService.ResolvePermission -> pirpc extension_ui_response
```

## 3. 신뢰 경계

Wails에 바인딩된 서비스의 모든 공개 메서드는 WebView에서 호출할 수 있다. WebView는 agent가 보낸 payload를 렌더링하므로 신뢰하지 않는다.

| 타입 | 사용처 | 규칙 |
| --- | --- | --- |
| `canvas.Service` | 프론트엔드에 바인딩 | 읽기 전용 |
| `canvas.API` | 프론트엔드에 바인딩 | 등록된 읽기 작업 실행·등록·시험 호출 |
| `canvas.Renderer` | 백엔드(`toolapi`) | 바인딩하지 않는다 |
| `desktop.SessionService` | 프론트엔드에 바인딩 | 세션 제어, 채팅, 권한 응답, 확인된 캔버스 삭제, 첨부파일 저장. 경로나 명령줄 인자, 환경변수를 WebView에서 받지 않는다 |
| `desktop.NotificationService` | 프론트엔드에 바인딩 | macOS 알림 전송(길이·제어문자 검증) |
| `desktop.Controller` | `main` | 바인딩하지 않는다 |

## 4. 의존 방향

```
main
  -> internal/desktop
  -> internal/sessionstore
  -> internal/pisession
  -> internal/pirpc, internal/toolapi
  -> internal/canvas
  -> internal/surface, internal/workdir, internal/uierr
```
