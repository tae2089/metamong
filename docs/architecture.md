# 아키텍처

제품 동작은 [`spec.md`](spec.md) §4가 기준이다. 이 문서는 코드 구조와 경계 규칙을 정한다.

## 1. 패키지 지도

| 경로 | 책임 | 상태 |
| --- | --- | --- |
| `main.go` | Wails 앱 조립. 서비스 생성, 바인딩, 창 생성. 로직을 두지 않는다 | 있음 |
| `internal/surface` | Surface 값 타입, 검증(`Validate`), 메모리 저장소(`Store`) | 있음 |
| `internal/canvas` | 저장소와 프론트엔드 연결. 읽기 전용 `Service`, 변경용 `Renderer` | 있음 |
| `internal/mcpserver` | MCP Streamable HTTP 서버. 토큰 middleware, 본문 크기 제한, `render_ui` · `request_input` 도구, 대기 중 입력 요청(`Inputs`) | 있음 |
| `internal/session` | 세션 수명. PTY, Claude Code 자식 프로세스(항상 대화형, spec D15), 토큰, MCP 서버 시작 · 종료, 임시 MCP 설정 · hook 설정 파일, 터미널 출력 묶음, hook으로 받는 agent 상태(spec §4.4) | 있음 |
| `frontend/src` | Lit 컴포넌트. 캔버스와 카드는 있음. 터미널(xterm.js), A2UI · vega-embed 렌더러는 예정 | 일부 있음 |

## 2. 데이터 흐름

### 렌더링 (spec §5.1)

```
claude (PTY child)
  -> HTTP POST 127.0.0.1:<port>/mcp  (Bearer token)
  -> mcpserver: token check, input decode
  -> canvas.Renderer.Render(surface)
       -> surface.Store.Upsert  (validate, store, assign revision)
       -> Emitter.Emit("surface:changed", stored surface)   # outside the store lock
  -> frontend: surface:changed listener -> card create, or update if revision is higher
  <- tool result {surface_id, status}
```

### 입력 요청 (spec §5.2)

```
claude -> mcpserver.request_input -> Renderer로 폼 surface 표시 (저장된 revision을 받음)
       -> Inputs에 (surface_id, revision)으로 등록. 같은 surface의 이전 요청은 cancelled
       -> 대기 (Submit | Cancel | timeout | 클라이언트 취소 | CancelAll)
       -> InputNotifier.InputClosed  # 프론트엔드가 폼을 읽기 전용으로 바꿈
frontend form action -> 정해진 이벤트 -> Inputs.Submit(surface_id, revision, values)
       <- tool result {status, values}
```

- 요청 ID는 폼 surface의 `revision`이다. 교체된 폼에서 늦게 온 제출은 revision이 달라 `ErrNoPendingInput`으로 거절된다.
- 세션이 끝나면 `Inputs.CancelAll()`을 부른다. 그 뒤에 들어온 요청은 기다리지 않고 바로 `cancelled`로 끝난다. 종료 중에 도착한 호출이 시간 초과까지 남지 않게 한다. `Inputs`는 다시 열리지 않으므로 세션마다 `NewInputs`로 새로 만든다.
- 프론트엔드 이벤트와 `InputNotifier`의 Wails 연결은 세션 단계에서 한다 (예정).

### 터미널

```
PTY read goroutine -> chan -> batch goroutine (16ms, 256KiB 넘으면 바로)
  -> session.OutputSink.TerminalOutput(sessionID, data)
  -> Wails event(base64) -> xterm.js write          # Wails 연결은 예정
xterm.js input/resize -> 터미널 전용 서비스(Write · Resize만) -> Session.Write / Session.Resize   # 예정. Session 자체는 바인딩하지 않는다
```

### Agent 상태 (spec §4.4)

```
claude hook -> HTTP POST 127.0.0.1:<port>/hooks/<event>  (Bearer token, body not read)
  -> RequireToken -> statusReporter: event -> status, report only on change
  -> session.StatusSink.AgentStatus(sessionID, status)   # Wails 연결은 예정
agent process reaped -> statusReporter: exited (later hooks ignored)
```

## 3. 신뢰 경계

Wails에 바인딩된 서비스의 **모든 공개 메서드는 WebView에서 호출할 수 있다**. WebView는 agent가 보낸 payload를 렌더링하므로 신뢰하지 않는다.

| 타입 | 사용처 | 규칙 |
| --- | --- | --- |
| `canvas.Service` | 프론트엔드에 바인딩 | 읽기 전용. 상태를 바꾸는 메서드를 추가하지 않는다 |
| `canvas.Renderer` | 백엔드(MCP 서버) | 바인딩하지 않는다. surface를 바꾸는 유일한 경로 |
| 폼 제출 | 프론트엔드 -> 백엔드 | 정해진 이벤트 하나로만 받는다. `Inputs.Submit`이 surface_id와 revision으로 대기 중 요청과 대조한다. 이벤트 연결은 예정 |
| 터미널 입력 · 크기 변경 | 프론트엔드 -> 백엔드 | 전용 서비스 메서드. 현재 세션 PTY에만 쓴다 (예정) |

검사 방법: `main.go`의 `application.NewService(...)` 목록에 `Renderer`나 세션 제어 타입이 들어가면 안 된다.

## 4. 의존 방향

위에서 아래로만 import한다.

```
main
  -> internal/session
  -> internal/mcpserver
  -> internal/canvas
  -> internal/surface
```

- `surface`는 다른 내부 패키지를 import하지 않는다.
- `canvas`는 `surface`만 import한다. Wails를 직접 import하지 않고 `Emitter` 인터페이스로 받는다.
- `mcpserver`는 자기 패키지에 둔 `Renderer` 인터페이스로 렌더러를 받는다. `canvas.Renderer`가 이를 만족한다. `surface`와 MCP SDK만 import하고 `canvas` · `session`은 import하지 않는다.
- `session`은 `mcpserver`의 handler를 자기 HTTP 서버의 `/mcp`에 붙이고 시작 · 종료한다. `/hooks/` 경로도 같은 서버에 두고 `mcpserver.RequireToken`으로 감싼다. `Renderer`와 `Inputs`는 `session.Config`로 받는다.
- `github.com/wailsapp/wails/v3`는 `main`과, 필요하면 `session`의 이벤트 어댑터에서만 import한다.

## 5. 확장 지점

spec §7의 확장 지점만 인터페이스로 둔다.

- `session.AgentLauncher`: MCP 설정 파일 경로 · hook 설정 파일 경로 · 토큰 · 작업 디렉터리를 받아 agent 실행 명령(`*exec.Cmd`)을 만든다. MVP 구현체는 `session.ClaudeCode`. 대화형 실행만 만든다(spec D15). 토큰은 환경변수로만 넘긴다.
- PTY: `session` 안의 비공개 인터페이스 `terminal`(읽기, 쓰기, 닫기, 크기 변경) 뒤에 둔다(spec D7). macOS 구현체는 `creack/pty`.
