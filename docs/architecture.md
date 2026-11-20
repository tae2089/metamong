# 아키텍처

제품 동작은 [`spec.md`](spec.md) §4가 기준이다. 이 문서는 코드 구조와 경계 규칙을 정한다.

## 1. 패키지 지도

| 경로 | 책임 | 상태 |
| --- | --- | --- |
| `main.go` | Wails 앱 조립. 서비스 생성, 바인딩, 창 생성, 이벤트 등록, 앱 종료 연결. 로직을 두지 않는다 | 있음 |
| `internal/surface` | Surface 값 타입, 검증(`Validate`), 메모리 저장소(`Store`) | 있음 |
| `internal/canvas` | 저장소와 프론트엔드 연결. 읽기 전용 `Service`, 변경용 `Renderer` | 있음 |
| `internal/mcpserver` | MCP Streamable HTTP 서버. 토큰 middleware, 본문 크기 제한, `render_ui` · `request_input` 도구, 대기 중 입력 요청(`Inputs`) | 있음 |
| `internal/session` | 세션 수명. PTY, Claude Code 자식 프로세스(항상 대화형, spec D15), 토큰, MCP 서버 시작 · 종료, 임시 MCP 설정 · hook 설정 파일, 터미널 출력 묶음, hook으로 받는 agent 상태(spec §4.4) | 있음 |
| `internal/transcript` | transcript 파일 따라 읽기(`Follower`)와 대화 메시지로 바꾸기(spec §4.6). 다른 내부 패키지를 import하지 않는다 | 있음 |
| `internal/uierr` | 사용자에게 보이는 바인딩 에러의 코드와 값(`Error`, `Cause`). 프론트엔드가 코드로 화면 언어 문구를 고른다(spec §4.14). 다른 내부 패키지를 import하지 않는다 | 있음 |
| `internal/workdir` | Agent 작업 폴더 `~/.metamong` 준비와 검사(spec §4.2). 다른 내부 패키지를 import하지 않는다 | 있음 |
| `internal/mcpapproval` | 작업 폴더 `.mcp.json`의 서버 이름 · 설정 지문 읽기와, 지문에 묶인 사용자의 서버별 허용 결정 저장(spec §4.2.2). 다른 내부 패키지를 import하지 않는다 | 있음 |
| `internal/claudetrust` | Claude 설정 파일(`.claude.json`)에서 폴더 신뢰(`hasTrustDialogAccepted`)를 읽고 쓰기(spec §4.2.3). 다른 내부 패키지를 import하지 않는다 | 있음 |
| `internal/sessionstore` | 세션 저장 파일의 읽기 · 쓰기 · 지우기와 폴더 검사(spec §4.8). `surface`만 import한다 | 있음 |
| `internal/desktop` | 앱과 세션 연결(spec §4.5, §4.7). 여러 세션(탭)의 시작 · 다시 열기 · 종료(`Controller`), 세션별 SurfaceStore와 transcript 읽기, 바인딩용 `TerminalService` · `SessionService`, 세션 · 입력 · 대화 알림을 프론트엔드 이벤트로 바꾸는 어댑터. Wails를 import하지 않는다 | 있음 |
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
claude -> mcpserver.request_input -> Renderer로 폼 surface 표시 (input: waiting, 저장된 revision을 받음)
       -> Inputs에 (surface_id, revision)으로 등록. 같은 surface의 이전 요청은 cancelled
       -> 대기 (Submit | Cancel | timeout | 클라이언트 취소 | CancelAll)
       -> InputNotifier.InputClosed -> Store.CloseInput (같은 revision의 input을 끝난 상태로)
                                    -> input:closed  # 프론트엔드가 폼을 읽기 전용으로 바꿈
frontend form action -> form:submit | form:cancel -> desktop.Controller -> Inputs.Submit | Inputs.Cancel
       <- tool result {status, values}
```

- 요청 ID는 폼 surface의 `revision`이다. 교체된 폼에서 늦게 온 제출은 revision이 달라 `ErrNoPendingInput`으로 거절된다.
- 세션이 끝나면 `Inputs.CancelAll()`을 부른다. 그 뒤에 들어온 요청은 기다리지 않고 바로 `cancelled`로 끝난다. 종료 중에 도착한 호출이 시간 초과까지 남지 않게 한다. `Inputs`는 다시 열리지 않으므로 세션마다 `NewInputs`로 새로 만든다.
- `InputNotifier`는 `internal/desktop`의 어댑터가 받는다. 어댑터는 세션 SurfaceStore의 `CloseInput`을 먼저 부르고 `input:closed` 이벤트를 보낸다. 그래서 다시 불러온 화면도 끝난 폼을 읽기 전용으로 그린다. 맞지 않는 제출 · 취소는 `desktop.Controller`가 `form:rejected`를 보내고 `main`이 로그를 남긴다.

### 터미널

```
PTY read goroutine -> chan -> batch goroutine (16ms, 256KiB 넘으면 바로)
  -> session.OutputSink.TerminalOutput(sessionID, data)
  -> desktop adapter -> terminal:output {session_id, data(base64)} -> xterm.js write   # xterm.js는 예정
xterm.js input/resize -> desktop.TerminalService(Write · Resize) -> Session.Write / Session.Resize   # Session 자체는 바인딩하지 않는다
```

### Claude 로그인 (spec §4.2.1)

```
login card -> desktop.SessionService.StartLogin -> session.ClaudeCode.Login: "claude auth login" (stdin/stdout pipe, PTY 없음)
  -> stdout scan: 허용 호스트 https URL 한 번 -> login:changed {waiting, url} -> 카드의 "로그인 페이지 열기"
login card code -> SubmitLoginCode -> Login.SubmitCode (검사한 한 줄) -> claude stdin
claude exit -> watchLogin -> "claude auth status" -> login:changed {done | failed | cancelled}
```

### `.mcp.json` 서버 승인 (spec §4.2.2)

```
New · Reopen -> Controller.requireReady -> requireLogin -> requireTrust -> claudetrust.Trusted(~/.claude.json, ~/.metamong)
  -> 신뢰 없음이면 folder_trust_required -> 신뢰 카드 -> TrustWorkFolder -> claudetrust.Trust
  -> requireMCPDecisions
```

```
New · Reopen -> Controller.requireReady -> mcpapproval.ProjectServers(~/.metamong) -> Store.Split
  -> 결정 없는 서버가 있으면 mcp_approval_required -> 승인 카드 -> PendingMCPServers · DecideMCPServer
  -> 모두 결정됨 -> session.Config.Enabled/DisabledMCPServers -> hook 설정 파일의 enabledMcpjsonServers · disabledMcpjsonServers
```

### Agent 상태 (spec §4.4)

```
claude hook -> HTTP POST 127.0.0.1:<port>/hooks/<event>  (Bearer token, body up to 1 MiB)
  -> RequireToken -> transcriptReporter: body transcript_path -> admit (spec §4.6), report only on change
       -> session.TranscriptSink.TranscriptPath(sessionID, path)
  -> statusReporter: event -> status, report only on change
  -> session.StatusSink.AgentStatus(sessionID, status) -> desktop adapter -> agent:status
agent process reaped -> statusReporter: exited, stops transcriptReporter (later hooks ignored)
```

## 3. 신뢰 경계

Wails에 바인딩된 서비스의 **모든 공개 메서드는 WebView에서 호출할 수 있다**. WebView는 agent가 보낸 payload를 렌더링하므로 신뢰하지 않는다.

| 타입 | 사용처 | 규칙 |
| --- | --- | --- |
| `canvas.Service` | 프론트엔드에 바인딩 | 읽기 전용. 상태를 바꾸는 메서드를 추가하지 않는다 |
| `canvas.API` | 프론트엔드에 바인딩 | 앱 설정의 읽기 작업 등록·시험 호출과 현재 surface에 선언된 등록 작업 실행을 맡는다. 저장된 인증 정보는 Go에서만 읽는다 |
| `canvas.Renderer` | 백엔드(MCP 서버) | 바인딩하지 않는다. surface를 바꾸는 유일한 경로 |
| 폼 제출 · 취소 | 프론트엔드 -> 백엔드 | `form:submit` · `form:cancel` 이벤트로만 받는다. Wails가 등록된 payload 타입으로 디코드한다. `Inputs`가 surface_id와 revision으로 대기 중 요청과 대조한다 |
| `desktop.TerminalService` | 프론트엔드에 바인딩 | `session_id`로 고른 세션의 PTY 입력·크기 변경·최근 출력 복원을 맡는다. 크기는 1–65535만 받는다 |
| `desktop.SessionService` | 프론트엔드에 바인딩 | 세션 제어, 대화, 사용자 확인을 거친 캔버스 삭제, 세션 첨부 폴더에 파일 저장(`SaveAttachment`, 크기 제한 있음)을 맡는다. 경로 · 명령줄 인자 · 환경변수를 받지 않는다. `Send`는 64KiB 이하 글만 받는다 |
| `desktop.NotificationService` | 프론트엔드에 바인딩 | `Notify(title, body)`로 macOS 알림 하나만 보낸다. 제목 1–200바이트, 본문 1–500바이트의 제어 · 서식 문자 없는 UTF-8만 받는다. Wails 알림 서비스는 바인딩하지 않고 `main`의 어댑터로만 쓴다(spec §4.7) |
| `desktop.Controller` | `main` | 바인딩하지 않는다. 앱 종료(`Close`)와 폼 제출 · 취소 연결에만 쓴다 |

검사 방법: `main.go`의 `application.NewService(...)` · `application.NewServiceWithOptions(...)` 인자에 `Renderer`, `desktop.Controller`, `session.Session`이 들어가면 안 된다.

## 4. 의존 방향

위에서 아래로만 import한다.

```
main
  -> internal/desktop
  -> internal/sessionstore
  -> internal/session
  -> internal/mcpserver
  -> internal/canvas
  -> internal/surface, internal/workdir, internal/transcript, internal/uierr, internal/mcpapproval, internal/claudetrust
```

- `surface`는 다른 내부 패키지를 import하지 않는다.
- `mcpapproval`은 다른 내부 패키지를 import하지 않는다. `main`이 결정 파일을 열고 `desktop`이 쓴다.
- `claudetrust`는 다른 내부 패키지를 import하지 않는다. `main`이 Claude 설정 파일 경로를 찾고 `desktop`이 신뢰를 읽고 쓴다.
- `transcript`, `workdir`, `uierr`는 다른 내부 패키지를 import하지 않는 맨 아래 패키지다. `uierr`는 `canvas`와 `desktop`이 쓴다. `session`은 훅 처리에 필요한 함수(`workdir.CaptureChanges`, `transcript.IsClaudeModelID`)만 부른다. 세션과 transcript 읽기의 연결(`session.TranscriptSink`에서 `Follower.SetPath`로)은 `desktop`이 맡는다.
- `canvas`는 `surface`와 `uierr`만 import한다. Wails를 직접 import하지 않고 `Emitter` 인터페이스로 받는다.
- `mcpserver`는 자기 패키지에 둔 `Renderer` 인터페이스로 렌더러를 받는다. `canvas.Renderer`가 이를 만족한다. `surface`와 MCP SDK만 import하고 `canvas` · `session`은 import하지 않는다.
- `session`은 `mcpserver`의 handler를 자기 HTTP 서버의 `/mcp`에 붙이고 시작 · 종료한다. `/hooks/` 경로도 같은 서버에 두고 `mcpserver.RequireToken`으로 감싼다. `Renderer`와 `Inputs`는 `session.Config`로 받는다.
- `sessionstore`는 `surface`만 import한다. 무엇을 언제 저장하고 어떻게 되살릴지는 `desktop`이 정한다. `main`이 폴더를 열고 저장된 세션을 읽어 `desktop.Controller`에 넘긴다.
- `desktop`은 `session` · `mcpserver` · `canvas` · `surface` · `transcript` · `workdir` · `sessionstore` · `mcpapproval` · `claudetrust`를 import한다. 프론트엔드로 가는 이벤트는 `Emitter` 인터페이스로 보낸다.
- `github.com/wailsapp/wails/v3`는 `main`에서만 import한다.

## 5. 확장 지점

spec §7의 확장 지점만 인터페이스로 둔다.

- `session.AgentLauncher`: MCP 설정 파일 경로 · hook 설정 파일 경로 · 토큰 · 작업 디렉터리를 받아 agent 실행 명령(`*exec.Cmd`)을 만든다. MVP 구현체는 `session.ClaudeCode`. 대화형 실행만 만든다(spec D15). 토큰은 환경변수로만 넘긴다.
- PTY: `session` 안의 비공개 인터페이스 `terminal`(읽기, 쓰기, 닫기, 크기 변경) 뒤에 둔다(spec D7). macOS 구현체는 `creack/pty`.
