# 메타몽 (Metamong) MVP Spec

- 상태: Draft
- 작성일: 2026-11-18

## 1. 개요

메타몽은 AI agent와 대화하면 agent가 UI와 차트를 실시간으로 그려 보여 주는 macOS 데스크톱 앱이다. 코딩 도구가 아니다.
메타몽은 기존 CLI agent(Claude Code)를 감싸서 실행한다. Agent는 메타몽이 제공하는 MCP 도구를 호출해 캔버스에 A2UI 화면이나 Vega-Lite 차트를 그린다.
사용자는 한 창에서 agent와 대화하고 캔버스를 본다. 캔버스의 폼에 입력한 값은 agent에게 돌아간다.

## 2. 목표

- Agent가 그린 UI와 차트가 실행 중에 바로 캔버스에 나타난다.
- 같은 화면은 새로 쌓이지 않고 그 자리에서 갱신된다.
- 사용자가 캔버스 폼으로 agent에게 구조화된 입력을 줄 수 있다.
- 사용자가 이미 쓰는 Claude Code의 인증과 요금제를 그대로 쓴다.

## 3. 결정 사항

| # | 주제 | 결정 | 근거 |
| --- | --- | --- | --- |
| D1 | Agent 연결 | 기존 CLI agent를 하위 프로세스로 실행하고, MCP로 렌더링 요청을 받는다 | 기존 agent의 인증, 도구, 품질을 재사용한다. Agent loop를 직접 만들지 않는다 |
| D2 | 화면 구성 | 한 창에 세션 탭, 대화 화면, 캔버스를 둔다. 탭마다 대화 화면과 PTY 터미널을 전환할 수 있다 | 대화 화면이 기본 작업 공간이다. 터미널은 권한 확인 창 · 슬래시 명령처럼 대화 화면이 다루지 못하는 입력에 쓴다 |
| D3 | 지원 agent | Claude Code만 지원한다. Agent 연결 계층은 인터페이스로 분리한다 | `--mcp-config` 플래그로 MCP를 주입하므로 사용자 설정 파일을 수정하지 않는다 |
| D4 | 렌더링 형식 | A2UI JSON(UI)과 Vega-Lite spec(차트)만 받는다 | 둘 다 코드 실행이 없는 선언형 데이터라 안전하다. LLM이 Vega-Lite 문법을 잘 안다 |
| D5 | 상호작용 | `render_ui`는 즉시 반환하고, `request_input`은 사용자 제출까지 기다린다 | 표준 MCP 요청과 응답 흐름 안에서 처리한다. 터미널 입력 주입이 필요 없다 |
| D6 | 세션 수 | 앱 하나에서 세션을 여러 개 연다. 세션마다 agent 프로세스, PTY, MCP 서버, 토큰, 캔버스를 따로 둔다. 동시에 실행 중인 세션은 8개까지다 | 새 세션을 쉽게 열고 오가며 관리할 수 있어야 한다. 세션끼리 자원을 나누지 않으면 한 세션의 실패가 다른 세션에 번지지 않는다 |
| D7 | 대상 OS | macOS만 지원한다. PTY는 인터페이스 뒤에 둔다 | Windows ConPTY 대응 비용을 MVP에서 제외한다 |
| D8 | MCP 연결 | 앱 안에서 `127.0.0.1` 임의 포트로 HTTP MCP 서버를 연다. 세션 토큰으로 인증한다 | 프로세스 하나로 구현이 끝난다. 같은 PC의 다른 프로세스가 끼어드는 것을 막는다 |
| D9 | 캔버스 동작 | `surface_id`가 같으면 그 카드를 갱신하고, 새 ID면 카드를 추가한다 | 차트가 제자리에서 변하고 이력도 남는다. A2UI의 surface 개념과 맞는다 |
| D10 | 앱 프레임워크 | Wails v3 (Go 1.26 이상) | v3.0.0이 2026-10-26 stable로 출시됐다. Go와 프론트엔드 사이 스트리밍과 custom transport를 제공한다 |
| D11 | 프론트엔드 | Lit (`@a2ui/lit`, `@a2ui/web_core`) | A2UI 공식 예제와 vegachart 카탈로그가 Lit 기반 Web Component라 그대로 쓰기 쉽다 |
| D12 | MCP 라이브러리 | `github.com/modelcontextprotocol/go-sdk` v1.x | 공식 SDK다. Streamable HTTP handler와 bearer 토큰 middleware를 제공한다 |
| D13 | 기존 MCP 서버 | `--strict-mcp-config`를 쓰지 않는다. 메타몽 서버를 사용자의 기존 MCP 서버에 추가한다 | 사용자가 평소 쓰던 agent 환경을 그대로 유지한다 |
| D14 | 토큰 전달 | 설정 파일에는 `${METAMONG_MCP_TOKEN}`만 적고, 실제 값은 하위 프로세스 환경변수로 넘긴다 | 토큰이 디스크에 남지 않는다 |
| D15 | 실행 모드 | Claude Code는 항상 PTY 안에서 대화형으로 실행한다. `-p` · `--print` 같은 헤드리스(비대화형) 모드는 코드 · 테스트 · `verify:live` 어디에서도 쓰지 않는다 | 헤드리스 모드는 사용할 수 없다. PTY 안의 대화형 세션이 제품의 전제다 |
| D16 | Agent 상태 | Claude Code `http` hook으로 상태(`working` · `blocked` · `done`)를 받고, 프로세스 종료는 `exited`로 직접 알린다. hook 설정은 `--settings` 임시 파일로 넘긴다. 상태는 참고용이다 | 화면 출력 추측(herdr의 기본 방식)보다 정확하고 Claude Code UI가 바뀌어도 깨지지 않는다. 이미 있는 loopback 서버와 토큰을 그대로 쓴다 |
| D17 | 대화 화면의 원본 | Claude Code가 쓰는 transcript JSONL 파일을 읽어 대화 화면을 만든다. 파일 경로는 hook 요청의 `transcript_path`로 받는다. 입력은 PTY에 bracketed paste로 넣는다 | D15 때문에 stream-json(헤드리스)을 쓸 수 없다. transcript는 대화형 모드에서도 쓰이고, 화면 출력을 해석하는 것보다 정확하다 |
| D18 | 세션 제어 바인딩 | `SessionService`(새 세션, 다시 열기, 닫기, 메시지 보내기)를 바인딩한다. 경로는 받지 않는다(D19) | 탭 UI에서 세션을 열고 닫아야 한다. WebView가 경로나 명령줄을 넘기지 못하게 해서 바인딩이 넓어지는 위험을 줄인다 |
| D19 | 고정 작업 폴더 | 모든 세션의 작업 디렉터리는 `~/.metamong`이다. 사용자가 폴더를 고르지 않는다 | 메타몽은 코딩 도구가 아니다. 폴더를 고르는 단계를 없애고, 신뢰 폴더 창이 처음 한 번만 뜨게 한다. 대신 작업 폴더 밖 파일은 Claude Code의 권한 확인을 거친다 |
| D20 | 캔버스 배치 | 캔버스는 12칸 그리드다. 사용자는 카드를 끌어 옮기고 모서리를 끌어 크기를 바꾼다. Agent는 `render_ui`의 `layout`으로 처음 배치를 제안한다. 사용자가 바꾼 배치가 이긴다 | 차트 여러 개를 대시보드처럼 나란히 본다. 새 의존성 없이 CSS 그리드로 만든다 |

## 4. 아키텍처

```
┌──────────────────────── Metamong (Wails app) ────────────────────────┐
│                                                                      │
│  Frontend (WebView)                    Backend (Go)                  │
│  ┌──────────────┐ ┌──────────────┐     ┌──────────────────────────┐  │
│  │ Terminal     │ │ Canvas       │◀───▶│ Session (session_id)     │  │
│  │ (xterm.js)   │ │ A2UI /       │     │  ├─ AgentLauncher (iface)│  │
│  │              │ │ Vega-Lite    │     │  │   └─ ClaudeCode impl  │  │
│  └──────▲───────┘ └──────────────┘     │  ├─ PTY (iface)          │  │
│         │                              │  │   └─ creack/pty impl  │  │
│         └──── PTY I/O via Wails ──────▶│  ├─ SurfaceStore (memory)│  │
│                                        │  └─ MCP server (HTTP)    │  │
│                                        └────────────▲─────────────┘  │
└─────────────────────────────────────────────────────┼────────────────┘
                                                      │ 127.0.0.1:<random>
                                                      │ Authorization: Bearer ${METAMONG_MCP_TOKEN}
                                      ┌───────────────┴──────────┐
                                      │ Claude Code (PTY child)  │
                                      │ --mcp-config <temp file> │
                                      └──────────────────────────┘
```

### 4.1 구성 요소

- **Session**: 세션 하나의 수명을 관리한다. Agent 프로세스, PTY, MCP 서버, 토큰, 임시 설정 파일, surface 목록을 소유한다. 모든 내부 메시지에 `session_id`를 붙인다.
- **AgentLauncher**: Agent 실행 명령과 MCP 연결 설정을 만든다. MVP 구현체는 Claude Code 하나다.
- **PTY**: 터미널 입출력, 화면 크기 변경, 프로세스 종료를 처리한다. MVP 구현체는 `creack/pty`다. PTY 출력은 16ms `time.Ticker`마다 묶어서 프론트엔드로 보내고, 묶음이 256KiB를 넘으면 주기를 기다리지 않고 바로 보낸다. 이벤트 payload는 base64다. 묶음 경계에서 잘린 UTF-8 문자가 JSON 인코딩 중 U+FFFD로 바뀌지 않게 하기 위해서다. 묶지 않으면 대량 출력에서 UI가 수백 ms 멈추고, Wails 창 이벤트 큐(64개)가 차서 Emit이 막힌다(§10 spike 결과, wailsapp/wails#6170 참고).
- **MCP server**: `go-sdk`의 `mcp.NewStreamableHTTPHandler`로 `render_ui`와 `request_input` 도구를 제공한다. 토큰 검증 middleware로 감싸고, 요청마다 토큰을 상수 시간 비교로 검증한다. 서버 이름은 `metamong`이다. 그래서 도구 이름은 `mcp__metamong__render_ui`, `mcp__metamong__request_input`이 된다.
- **Hook endpoint**: 같은 서버의 `/hooks/<event>` 경로로 Claude Code hook 요청을 받아 agent 상태를 정한다(§4.4). MCP와 같은 토큰 검증을 거친다.
- **SurfaceStore**: `surface_id`별 최신 payload와 생성 순서를 메모리에 보관한다. 앱을 재시작해도 세션 저장(§4.8)으로 되살린다.
- **Canvas**: Lit Web Component로 만든다. Surface를 카드로 표시한다. A2UI는 `@a2ui/lit`와 `@a2ui/web_core`의 `MessageProcessor`로 그린다. `MessageProcessor`는 `STRICT_VALIDATION`으로 만든다. 기본 검증은 모르는 컴포넌트도 통과시키기 때문이다. `kind: "vega-lite"` 카드는 `vega-embed`로 직접 그린다. A2UI 화면 안의 차트는 `@a2ui/catalog-vegachart`로 그린다. 이 패키지는 npm에 없어서(2026-11-18 기준) `github.com/a2ui-project/a2ui@0d3ebdcd` 소스를 `frontend/src/vendor/vegachart/`에 복사하고 legacy 데코레이터를 `static properties`로 바꿔 쓴다. 출처 커밋과 라이선스는 그 디렉터리에 기록한다. npm에 배포되면 그 패키지로 바꾸는 것을 검토한다.

### 4.2 세션 시작 흐름

앱이 뜨면 세션 없이 빈 화면과 "새 세션" 버튼을 보여 준다. 사용자가 새 세션을 열면(`SessionService.New`, §4.7) Go가 바로 세션을 시작한다.

Agent의 작업 디렉터리는 `~/.metamong`이다(D19). 폴더가 없으면 권한 `0700`으로 만든다. 이미 있으면 링크를 따라가지 않고 검사한다. 심볼릭 링크이거나, 디렉터리가 아니거나, 소유자가 현재 사용자가 아니거나, group · other 쓰기 권한이 있으면 시작 실패다. 검사를 통과하면 `~/.metamong/.mcp.json`, `~/.metamong/.claude/settings.json`, `~/.metamong/.claude/settings.local.json`이 있는지 본다. 있으면 세션은 그대로 시작하고 파일을 지우지 않는다. 대신 찾은 파일의 `~/.metamong` 기준 상대 경로를 `session:changed`의 `warnings`로 알리고, 프론트엔드는 이를 알림(§4.7)으로 보인다. 다시 열기(§4.7)도 폴더 검사와 설정 파일 확인을 새로 하고 `warnings`를 새 값으로 바꾼다. 이 파일들은 모든 세션의 agent 설정(MCP 서버 · 훅)을 바꿀 수 있기 때문이다. 존재 확인은 링크를 따라가지 않는다. 심볼릭 링크도 있는 것으로 본다. 알림은 경로를 텍스트로만 그린다.

세션 시작에 실패하면 원인을 오류 창으로 보여 준다. 앱과 다른 세션은 계속 동작한다. 세션이 뜬 뒤 시작 중에 받은 터미널 크기만 적용하지 못하면 시작 실패로 보지 않는다. 로그만 남기고 세션을 계속 쓴다. 다음 크기 변경이 다시 적용한다.

1. 세션 ID와 무작위 토큰을 만든다.
2. MCP 서버를 `127.0.0.1:0`에 바인딩해서 임의 포트를 받는다.
3. MCP 설정 JSON을 임시 파일에 쓴다. 파일 권한은 `0600`이다. 토큰 값은 파일에 쓰지 않는다.

   ```json
   {
     "mcpServers": {
       "metamong": {
         "type": "http",
         "url": "http://127.0.0.1:<port>/mcp",
         "headers": { "Authorization": "Bearer ${METAMONG_MCP_TOKEN}" },
         "timeout": 3600000
       }
     }
   }
   ```

   Hook 설정 JSON도 임시 파일에 쓴다. 권한과 토큰 규칙은 MCP 설정 파일과 같다. 이벤트마다 아래 hook 하나를 둔다. `<event>`는 이벤트 이름이다(§4.4).

   ```json
   {
     "type": "http",
     "url": "http://127.0.0.1:<port>/hooks/<event>",
     "headers": { "Authorization": "Bearer $METAMONG_MCP_TOKEN" },
     "allowedEnvVars": ["METAMONG_MCP_TOKEN"],
     "timeout": 5
   }
   ```

4. PTY 안에서 아래 명령을 실행한다. 메타몽 도구 2개는 미리 허용해서 첫 호출 때 권한 확인 창이 뜨지 않게 한다.

   ```
   claude --mcp-config <temp file> --settings <hook file> \
     --allowedTools mcp__metamong__render_ui mcp__metamong__request_input
   ```

   `--settings`는 같은 키만 덮어쓰고, hook 항목은 사용자의 다른 설정과 합쳐진다. 사용자의 기존 hook도 그대로 실행된다.

   `--allowedTools`는 뒤따르는 위치 인자를 모두 도구 이름으로 받는다. 초기 프롬프트 같은 위치 인자를 넘기려면 `--allowedTools`보다 앞에 둔다.

   Claude Code는 시작할 때 아래 확인 창을 터미널에 띄울 수 있다. 메타몽은 이 창을 건너뛰지 않는다. 사용자가 터미널에서 답하기 전까지 메타몽 도구는 연결되지 않는다.

   - `~/.metamong`을 처음 열 때의 "이 폴더를 신뢰하는가" 창. 기본 선택은 종료다. Claude Code가 답을 기억하면 다음 세션부터는 뜨지 않는다.
   - 작업 디렉터리에 `.mcp.json`이 있을 때의 "New MCP server found in this project" 승인 창. 메타몽은 `~/.metamong`에 `.mcp.json`을 만들지 않으므로, 사용자나 agent가 그 파일을 넣었을 때만 뜬다.

   `--strict-mcp-config`로 승인 창을 없앨 수 있지만 사용자의 기존 MCP 서버도 모두 빠지므로 쓰지 않는다(D13).

   하위 프로세스 환경변수:

   | 변수 | 값 | 목적 |
   | --- | --- | --- |
   | `METAMONG_MCP_TOKEN` | 세션 토큰 | 설정 파일의 `${...}` 확장에 쓴다 |
   | `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` | `0` | `request_input` 대기 중 idle timeout(HTTP 기본 5분)으로 호출이 끊기지 않게 한다 |
   | `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` | `0` | 2분 넘은 호출이 백그라운드 작업으로 넘어가지 않게 한다 |
   | `TERM` | `xterm-256color` | 앱 터미널(xterm.js)이 해석하는 터미널 종류를 알린다. 부모의 값을 덮어쓴다 |

   나머지 환경변수는 앱 프로세스에서 그대로 물려받는다. 같은 이름이 이미 있으면 위 값으로 바꾼다. 앱을 Claude Code 세션 안에서 띄우면(예: Claude Code 안에서 `wails3 task dev`) `CLAUDECODE` · `CLAUDE_CODE_*`가 물려 들어가고, 자식 Claude Code가 transcript를 쓰지 않아 대화 화면이 빈다(§10). 메타몽은 이 변수들을 걸러 내지 않는다. Finder에서 연 앱에는 이 변수들이 없다. 개발 중에는 앱을 Claude Code 밖의 터미널에서 띄운다.

5. PTY 출력을 프론트엔드 터미널로 전달한다.

### 4.3 세션 종료 흐름

1. Agent 프로세스에 종료 신호를 보낸다. 제한 시간 안에 끝나지 않으면 강제 종료한다.
2. 대기 중인 `request_input` 호출을 모두 취소 결과로 끝낸다.
3. MCP 서버를 닫는다. 같은 서버의 hook 경로도 함께 닫힌다.
4. 임시 설정 파일(MCP 설정, hook 설정)을 삭제한다.

- 앱을 끝낼 때는 이 흐름을 먼저 끝낸 뒤 Wails 앱을 끝낸다.
- Agent가 스스로 끝나면(`/exit` 등) 위 정리 단계를 바로 실행하고 상태를 `exited`로 표시한다. 탭과 대화 화면, 캔버스는 남긴다. 사용자는 그 탭을 다시 열거나(§4.7) 닫을 수 있다.

### 4.4 Agent 상태

Claude Code가 보낸 hook 이벤트로 상태를 정한다.

| 이벤트 | 조건 | 상태 |
| --- | --- | --- |
| `UserPromptSubmit` | | `working` |
| `PostToolUse`, `PostToolUseFailure` | | `working` |
| `PermissionRequest` | 권한 확인 창이 뜸 | `blocked` |
| `PreToolUse` | matcher `mcp__metamong__request_input`만 | `blocked` |
| `Stop`, `StopFailure` | 응답이 끝남 | `done` |
| (hook 아님) | agent 프로세스가 끝남 | `exited` |

- 상태가 바뀔 때만 알린다. 같은 상태를 연달아 알리지 않는다.
- `exited` 뒤에 온 hook은 무시한다.
- 이벤트는 URL 경로로만 구분한다. Hook 요청 본문에서는 최상위 `transcript_path` 문자열 하나만 꺼낸다(§4.6). 다른 필드는 쓰지 않고, 본문은 로그에 남기지 않는다. 본문에는 프롬프트와 도구 입력 · 출력이 들어 있기 때문이다. 본문이 1MiB를 넘거나 JSON이 아니면 경로를 건너뛰고 상태만 처리한다.
- 모든 hook 요청에서 transcript 경로를 받는다. `/clear`로 대화가 새 파일로 바뀌면 다음 `UserPromptSubmit`이 새 경로를 가져온다. `SessionStart` `http` hook은 오지 않으므로 등록하지 않는다(§10).
- 모르는 이벤트 이름은 404로 거부한다.
- Hook 응답은 빈 본문의 204다. Claude Code는 이것을 "결정 없음"으로 처리하므로 권한 판단과 도구 실행에 끼어들지 않는다.
- 상태는 참고용이다. 관리 설정(`allowManagedHooksOnly`, `allowedHttpHookUrls`)이 hook을 막거나, 사용자가 응답 중에 중단하면 상태가 늦거나 틀릴 수 있다. 이때도 터미널, 캔버스, MCP 도구는 그대로 동작한다.

### 4.5 앱 이벤트 (Go ↔ 프론트엔드)

프론트엔드와 Go 백엔드는 아래 Wails 이벤트와 바인딩 서비스로만 주고받는다. 이름은 `영역:동작` 꼴이다. payload 필드 이름은 snake_case다.

Go에서 프론트엔드로 보내는 이벤트:

| 이벤트 | payload | 언제 |
| --- | --- | --- |
| `surface:changed` | `{"session_id", "surface"}`. `surface`는 §5.1 저장값 | surface가 추가 · 갱신될 때 |
| `terminal:output` | `{"session_id", "data"}`. `data`는 PTY 출력 묶음의 base64 | 출력 묶음마다(§4.1) |
| `agent:status` | `{"session_id", "status"}`. `status`는 §4.4의 값 | 상태가 바뀔 때 |
| `input:closed` | `{"session_id", "surface_id", "revision", "status"}`. `status`는 `submitted` · `cancelled` · `timeout` | `request_input` 대기가 끝날 때(§5.2). SurfaceStore의 `input`을 바꾼 뒤 보낸다. 프론트엔드는 그 폼을 읽기 전용으로 바꾼다 |
| `form:rejected` | `{"session_id", "surface_id", "revision"}`. 받은 `form:submit` · `form:cancel`의 값 그대로 | 백엔드가 `form:submit` · `form:cancel`을 받아들이지 않았을 때(아래). 프론트엔드는 그 폼이 아직 `waiting`이면 잠금을 풀고 알린다 |
| `chat:messages` | `{"session_id", "replace", "messages"}`. `messages`는 §4.6의 메시지 배열 | transcript에서 새 메시지를 읽었을 때. `replace`가 참이면 그 세션의 대화 화면을 통째로 바꾼다 |
| `session:changed` | `{"session_id", "title", "status", "warnings"}`. `status`는 §4.4의 값이고, agent를 띄운 뒤 첫 상태가 오기 전에는 `idle`이다. `warnings`는 세션 시작이나 다시 열기 때 찾은 설정 파일의 `~/.metamong` 기준 상대 경로 배열이다. 없으면 빈 배열이다(§4.2) | 세션이 생기거나 제목 · 상태가 바뀌거나 닫힐 때. 닫히면 `status`가 `closed`다 |

프론트엔드에서 Go로 보내는 것:

| 경로 | payload | 하는 일 |
| --- | --- | --- |
| `form:submit` 이벤트 | `{"session_id", "surface_id", "revision", "values"}` | 대기 중 요청을 `submitted`로 끝낸다 |
| `form:cancel` 이벤트 | `{"session_id", "surface_id", "revision"}` | 대기 중 요청을 `cancelled`로 끝낸다 |
| `TerminalService.Write(session_id, data string)` | 키 입력(UTF-8 문자열) | 그 세션 PTY에 쓴다 |
| `TerminalService.Resize(session_id string, cols, rows int)` | 터미널 칸 수 | 그 세션 PTY 크기를 바꾼다. 1–65535 밖이면 오류 |
| `SessionService.New()` | 없음 | 새 세션을 시작하고 새 `session_id`를 돌려준다 |
| `SessionService.Reopen(session_id)` | 끝난 세션 ID | §4.7 |
| `SessionService.Close(session_id)` | 세션 ID | 세션을 끝내고(§4.3) 탭을 없앤다 |
| `SessionService.Send(session_id, text)` | 입력창의 글(UTF-8, 64KiB 이하) | §4.6의 입력 규칙으로 그 세션 PTY에 쓴다 |
| `SessionService.List()` | 없음 | 열린 세션 목록(`session:changed` payload 배열) |
| `SessionService.Messages(session_id)` | 세션 ID | 그 세션 대화 화면의 지금 메시지 배열(§4.6). 모르는 세션이면 오류 |

- `form:submit` · `form:cancel`의 `session_id` · `surface_id` · `revision`이 대기 중 요청과 맞지 않으면(이미 끝났거나 교체된 폼, 또는 폼을 그린 뒤 대기가 아직 등록되기 전) 요청을 끝내지 않고 로그를 남긴 뒤 같은 세 값으로 `form:rejected`를 보낸다. 받아들이면 프론트엔드는 결과를 `input:closed`로 안다. payload를 등록된 타입으로 디코드하지 못하면 Wails가 이벤트를 전달하지 않고 프론트엔드의 `Events.Emit` 호출을 오류로 끝낸다. 어느 폼인지 모르므로 `form:rejected`는 보내지 않는다. 카드는 보내기 실패로 처리해 잠금을 풀고 오류를 보여 준다.
- 모르는 `session_id`나 이미 끝난 세션에 쓰면 `Write`와 `Send`는 오류를 돌려주고 아무것도 하지 않는다. `Resize`는 시작 중인 세션이면 크기를 기억했다가 첫 크기로 쓴다.
- 바인딩 서비스는 `canvas.Service`(읽기 전용, 세션별 조회), `TerminalService`, `SessionService` 셋이다. 어떤 메서드도 경로 · 명령줄 인자 · 환경변수를 WebView에서 받지 않는다(§6).

### 4.6 대화 화면

탭마다 대화 화면을 둔다. 대화 화면은 transcript를 읽어 그리고, 입력은 PTY로 보낸다. 대화 화면이 없어도 터미널만으로 모든 작업을 할 수 있어야 한다.

**transcript 경로 받기**

- Hook 요청의 `transcript_path`(§4.4)를 아래 조건을 모두 만족할 때만 받는다. 하나라도 어기면 버리고 경고 로그를 남긴다. 로그에 경로 값은 남기지 않는다.
  - 절대 경로이고 `filepath.Clean`한 값과 같다.
  - 확장자가 `.jsonl`이다.
  - 심볼릭 링크를 푼 실제 경로가 `<Claude 설정 폴더>/projects/` 아래다. Claude 설정 폴더는 앱 환경에 `CLAUDE_CONFIG_DIR`가 있으면 그 값, 없으면 `~/.claude`다.
  - 파일이 아직 없을 수 있다. 있으면 일반 파일이어야 한다.
- 받은 경로의 심볼릭 링크를 푼 실제 경로가 지금 읽는 경로와 다르면 새 경로로 바꾸고 처음부터 다시 읽는다(`replace: true`). 비교와 이후 읽기는 모두 실제 경로로 한다. 글자는 달라도 같은 파일을 가리키면 바꾸지 않는다.

**transcript 읽기**

- 처음에는 파일 끝 2MiB만 읽는다. 잘린 첫 줄은 버린다.
- 그 뒤에는 250ms마다 파일 크기를 확인하고 늘어난 부분만 읽는다. 파일이 줄어들거나 바뀌면 다시 읽는다(`replace: true`).
- 새 경로의 파일이 아직 없으면 빈 메시지 배열로 바꾸고(`replace: true`) 파일이 생기기를 기다린다.
- 줄 끝(`\n`)이 없는 마지막 줄은 다음 확인 때 다시 읽는다. 1MiB를 넘는 한 줄과 JSON이 아닌 줄은 건너뛴다.
- 읽기 오류는 대화 화면에만 영향을 준다. 세션, 터미널, 캔버스, MCP 도구는 계속 동작한다.

**메시지로 바꾸기**

transcript 한 줄(JSON 객체)에서 아래 필드만 읽는다. 최상위 `type`이 `user`나 `assistant`인 줄만 쓴다. `api-request-blob`처럼 `message`가 있어도 `type`이 다른 줄, 모르는 `type`, 나머지 필드는 무시한다. `isMeta`가 참인 줄과, 글이 `<command-`나 `<local-command-`로 시작하는 사용자 줄(슬래시 명령 기록)도 건너뛴다.

| transcript | 메시지 |
| --- | --- |
| `type: "user"`, `message.content`가 문자열이거나 `text` 블록 | `role: "user"`, `kind: "text"` |
| `type: "assistant"`, `text` 블록 | `role: "assistant"`, `kind: "text"` |
| `type: "assistant"`, `tool_use` 블록 | `role: "assistant"`, `kind: "tool"`, `tool_name`은 블록의 `name` |
| `type: "user"`, `tool_result` 블록 | 새 메시지를 만들지 않는다. `is_error`가 참이면 `tool_use_id`가 같은 도구 메시지의 `is_error`를 참으로 바꾼다 |

- 메시지 모양: `{"id", "role", "kind", "text", "tool_name", "is_error"}`. `id`는 transcript 줄의 `uuid`와 블록 순서로 만든다.
- `uuid`가 없는 줄은 건너뛴다.
- `replace`가 거짓인 묶음에서 이미 받은 `id`의 메시지는 그 자리에서 바꾸고, 새 `id`는 끝에 붙인다. `is_error`가 바뀐 도구 메시지는 같은 `id`로 다시 보낸다.
- 앱은 탭마다 보낸 묶음을 위 규칙대로 쌓아 둔다. 대화 화면은 붙을 때(WebView 새로 고침 포함) `chat:messages`를 먼저 구독하고 `SessionService.Messages`로 지금 메시지를 받는다. 받는 동안 온 묶음이 더 새롭다. `replace`가 참인 묶음이 왔으면 받은 목록을 버린다. 아니면 받은 목록 순서를 따르되 같은 `id`는 묶음의 메시지를 쓰고, 묶음에만 있는 메시지는 끝에 붙인다.
- 도구 입력과 도구 결과 본문, `thinking` 블록은 프론트엔드로 보내지 않는다.
- 프론트엔드는 `text`를 글자로만 그린다. HTML로 해석하지 않는다(§6).

**입력 보내기**

- `SessionService.Send`는 글에서 ESC(`\x1b`)를 지우고 줄바꿈을 `\r`로 바꾼 뒤 `\x1b[200~` … `\x1b[201~`로 감싸 PTY에 쓴다. 이어서 `\r`을 따로 써서 제출한다.
- 빈 글(공백만 있는 글 포함)은 보내지 않는다.
- 상태가 `blocked`면 대화 화면에 "터미널에서 확인이 필요합니다" 안내와 터미널 전환 버튼을 보여 준다. 메타몽은 권한 결정을 대신하지 않는다(§4.4).
- 새 세션과 다시 연 세션은 터미널 화면으로 시작한다. 신뢰 폴더 창과 `.mcp.json` 승인 창은 시작을 막고, 신뢰 폴더 창의 기본 선택은 "No, exit"라서 입력창의 Enter가 세션을 끝낼 수 있다. 사용자가 대화 화면으로 바꾼다.
- transcript 줄은 응답 중에 계속 붙고, `Stop` hook 뒤에도 몇 줄 더 붙는다. 그래서 `Stop`에서 읽기를 멈추지 않는다.

### 4.7 여러 세션

- 세션마다 §4.2–4.6을 따로 실행한다. 토큰, 포트, 임시 파일, SurfaceStore, transcript 읽기를 나누지 않는다.
- 실행 중인 세션이 8개면 `New`와 `Reopen`은 오류를 돌려준다. 시작하는 중에 닫은 세션도 그 시작이 끝날 때까지 센다.
- 탭 제목은 첫 사용자 메시지의 앞 40자다. 메시지가 없으면 "새 세션"이다.
- 세션 목록은 창 왼쪽 사이드바에 만든 순서로 둔다. 각 줄에는 상태 점, 제목, 상태 글자를 보이고, 닫기 버튼(`Close`)을 둔다. `exited` 세션의 줄과 그 세션의 agent 패널 머리에는 "다시 열기" 버튼(`Reopen`)을 보인다. 사이드바는 Cmd+B로, agent 패널은 Cmd+L로 접고 펼친다.
- 알림: 세션이 실행 중에 `exited`가 되면, 그리고 새 세션이나 다시 연 세션의 `warnings`가 비어 있지 않으면 알림을 하나 만든다. 앱 시작 때 되살린 세션과 `Close`로 닫은 세션은 알리지 않는다. 다시 열기가 시작에 실패하면 알림을 만들지 않는다. 그 실패는 오류 창으로 알린다. 알림은 창 오른쪽 위에 잠깐 떴다가 사라지고, 제목 줄의 알림 버튼(벨) 목록에 남는다. 벨에는 확인하지 않은 알림 수를 보인다. 목록의 알림은 "확인"을 누르면 지워진다. 확인하지 않은 알림은 그 viewer의 앱 저장소에 남아 다음 실행 때도 보인다. 알림의 "세션으로 이동"은 그 세션을 활성 세션으로 만든다.
- 새로 연 세션이 활성 세션이 된다. 활성 세션을 닫으면 목록의 다음 세션, 없으면 이전 세션이 활성 세션이 된다.
- 캔버스는 창의 주 영역이고, 대화 화면 · 터미널은 오른쪽 agent 패널에 둔다. 사용자는 패널 너비를 끌어서 바꾸고, 패널을 접어 캔버스를 넓게 볼 수 있다. 접어도 세션은 계속 동작한다.
- 탭마다 대화 화면, 터미널, 캔버스를 따로 둔다. 활성 탭이 아닌 세션의 터미널 출력과 대화 메시지도 받아 둔다. 활성 세션을 바꿨을 때 빠진 내용이 없어야 한다.
- `Reopen`은 `exited` 세션에만 쓸 수 있다. 앱 재시작으로 되살린 세션(§4.8)도 `exited`다. 같은 탭과 `session_id`, 캔버스를 유지하고 `~/.metamong`에서 agent를 새로 띄운다. 새 토큰과 새 MCP 서버를 쓴다. 마지막으로 받은 transcript 파일 이름(확장자 뺀 부분)이 UUID 꼴이면 `--resume <그 값>`을 §4.2 명령에 붙인다. 아니면 새 대화로 시작한다.
- 앱을 끝내면 모든 세션을 §4.3대로 끝낸다. 세션 목록과 캔버스는 §4.8대로 저장해 두었다가 다음 실행 때 되살린다. transcript 파일은 Claude Code의 것이라 메타몽이 지우지 않는다.
- 앱을 끝내는 중에 부른 `SessionService` 메서드가 그 때문에 실패하면, 거부된 Promise의 `cause`가 `{"code": "closed"}`다. 프론트엔드는 이 오류에 오류 창을 띄우지 않는다. 앱이 곧 닫히기 때문이다.

### 4.8 세션 저장

- 세션마다 파일 하나를 `<사용자 설정 폴더>/metamong/sessions/<session_id>.json`에 둔다. 사용자 설정 폴더는 Go `os.UserConfigDir()`의 값이다(macOS는 `~/Library/Application Support`). Agent 작업 폴더(`~/.metamong`) 밖에 두어 agent가 저장 파일을 바꾸지 못하게 한다.
- 폴더는 권한 `0700`으로 만들고, 파일은 `0600`으로 쓴다. 폴더가 심볼릭 링크이거나, 디렉터리가 아니거나, 소유자가 현재 사용자가 아니거나, group · other 쓰기 권한이 있으면 저장하지도 불러오지도 않고 경고 로그를 남긴다. 앱과 세션은 계속 동작한다.
- 파일에는 `session_id`, 제목, 만든 시각, 마지막으로 받은 transcript 경로(§4.6), SurfaceStore의 surface 전부(생성 순서, `revision`, `input` 포함)를 넣는다. 토큰, 포트, 터미널 출력, 대화 메시지는 넣지 않는다. 대화는 transcript에서 다시 읽는다.
- 세션을 만들 때, surface가 바뀔 때(`render_ui`, `request_input`, 입력 끝남), 제목이 바뀔 때, 새 transcript 경로를 받을 때 쓴다. 같은 폴더의 임시 파일에 쓰고 이름을 바꿔 통째로 바꾼다. 쓰기에 실패하면 경고 로그만 남기고 세션은 계속한다.
- `Close`로 닫은 세션과 시작에 실패해 사라진 세션의 파일은 지운다. 지우기에 실패하면 경고 로그만 남긴다. 남은 파일은 다음 실행 때 세션으로 되살아난다. 앱을 끝낼 때는 지우지 않는다.
- 앱을 시작하면 모든 파일을 읽어 만든 시각 순서로 세션을 되살린다. 되살린 세션은 아래와 같다.
  - 상태는 `exited`이고 agent를 띄우지 않는다. 사용자가 "다시 열기"(`Reopen`)를 누르면 §4.7대로 `--resume`으로 이어간다.
  - 실행 중이 아니므로 §4.7의 8개 제한에 세지 않는다. `warnings`는 빈 배열이다.
  - 제목은 저장한 값의 앞 40자다. UTF-8이 아니거나 비었으면 "새 세션"이다.
  - 캔버스는 저장한 surface로 바로 보인다. `input`이 `waiting`인 폼은 기다리는 요청이 없으므로 `cancelled`로 바꾼다.
  - transcript 경로는 §4.6의 조건으로 다시 검사한다. 통과하면 대화를 다시 읽고, 아니면 경로를 버리고 경고 로그를 남긴다. 로그에 경로 값은 남기지 않는다.
- 읽을 수 없는 파일(JSON 오류, 파일 이름과 `session_id`가 다름, surface 검사(§5.1) 실패, 같은 `surface_id`가 두 번 나옴)은 건너뛰고 경고 로그를 남긴다. 그 파일은 지우지 않는다.

### 4.9 캔버스 배치

- 캔버스는 12칸 그리드다. 카드마다 배치 `{"x", "y", "w", "h"}`를 가진다. `x`는 왼쪽부터 센 열(0–11), `y`는 위부터 센 행(0 이상), `w`는 열 수, `h`는 행 수다. 행 하나는 40px이고 칸 사이는 12px이다.
- 카드 크기는 배치가 정한다. 내용이 카드보다 크면 카드 안에서 스크롤한다. 카드는 캔버스 너비를 넘지 않는다.
- 카드의 배치는 아래 순서로 정한다.
  1. 사용자가 이 세션에서 저장한 배치
  2. surface의 `layout`(§5.1)
  3. 그 카드가 지금 화면에 있던 배치. `layout` 없이 다시 그린 카드는 제자리에 남는다
  4. 새 카드는 전체 폭(`w` 12), `h` 8로 맨 아래에 붙는다
- 카드가 겹치면 아래 카드를 밀어낸다. 그 뒤 모든 카드를 위로 당겨 빈 행을 없앤다. 위쪽(`y`가 작은) 카드부터, 같은 행이면 왼쪽 카드부터 자리를 잡는다.
- 사용자는 카드 제목 줄을 끌어 옮긴다. 제목 줄의 버튼은 끌기로 쓰지 않는다. 끄는 동안 다른 카드가 밀려나고, 놓으면 그 자리에 둔다.
- 사용자는 카드 오른쪽 아래 손잡이(`aria-label="카드 크기"`)를 끌어 칸 단위로 크기를 바꾼다. `w`는 2–12, `h`는 2–40이고, 카드는 오른쪽 끝을 넘지 않는다.
- 사용자가 옮기거나 크기를 바꾸면, 놓은 순간의 모든 카드 배치를 그 세션의 배치로 저장한다. 저장은 그 viewer의 `localStorage`에 세션별로 둔다. 그래서 앱을 다시 열어도 남는다. 저장값에 없는 새 카드는 위 2–4번으로 정한다. 저장값이 모양에 맞지 않으면 그 카드 값을 버린다. 저장소를 못 쓰면 이번 실행 동안만 남는다.
- 세션을 닫으면(`Close`) 그 세션의 저장 배치를 지운다.
- 캔버스 너비가 600px보다 좁으면 카드를 배치 순서(위에서 아래, 왼쪽에서 오른쪽)대로 한 줄에 하나씩 전체 폭으로 쌓는다. 높이는 `h`를 쓴다. 이때는 옮기거나 크기를 바꿀 수 없다.

## 5. MCP 도구 계약

### 5.0 서버 안내문 (instructions)

MCP 서버는 연결 응답(`initialize`)의 `instructions`에 안내문을 담는다. Claude Code는 이 안내문을 시스템 프롬프트에 넣는다. 그래서 Agent는 세션을 열자마자 메타몽 안에서 돌고 있다는 것을 안다. 실행 인자(§4.2)는 바꾸지 않는다.

안내문에는 아래를 적는다.

- Agent는 메타몽 데스크톱 앱 안에서 실행 중이고, 사용자는 터미널 옆 캔버스를 본다.
- 캔버스 · 화면 · UI · 차트 · 그래프 · 표 · 대시보드를 보여 달라는 요청은 `render_ui`로 캔버스에 그리라는 뜻이다. 파일(HTML 등)을 만들거나 터미널에 텍스트로 그리지 않는다.
- 차트는 `kind` `"vega-lite"`, 그 밖의 화면은 `kind` `"a2ui"`로 그린다.
- 사용자에게 값이나 선택을 받아야 하면 `request_input`으로 캔버스 폼을 띄운다.
- 캔버스는 12칸 그리드다. 카드 여러 개를 나란히 둘 때는 `render_ui`의 `layout`으로 배치한다.

### 5.1 `render_ui`

캔버스에 surface를 그리거나 갱신한다. 그린 직후 반환한다.

입력:

| 필드 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| `surface_id` | string | 예 | Surface 식별자. 같은 값이면 기존 카드를 갱신한다 |
| `kind` | `"a2ui"` \| `"vega-lite"` | 예 | Payload 형식 |
| `title` | string | 아니요 | 카드 제목 |
| `payload` | array \| object | 예 | A2UI 메시지 목록(array) 또는 Vega-Lite spec(object) |
| `layout` | object | 아니요 | 카드 배치 `{"x", "y", "w", "h"}`(§4.9). 사용자가 저장한 배치가 있으면 쓰지 않는다 |

`layout`의 네 값은 모두 정수이고 모두 있어야 한다. `x`는 0–11, `w`는 2–12, `x + w`는 12 이하, `y`는 0–1000, `h`는 2–40이다. 어기면 저장하지 않고 어느 값이 틀렸는지 적은 오류 결과를 돌려준다. 같은 `surface_id`로 `layout` 없이 다시 호출하면 카드는 제자리에 남는다.

`kind`가 `"a2ui"`이면 `payload`는 surface 전체를 그리는 A2UI v1.0 메시지 목록이다. 첫 메시지는 `createSurface`이고, 이어서 `updateComponents`와 `updateDataModel`을 쓴다. 메타몽은 `surface_id`를 A2UI의 `surfaceId`로 그대로 쓴다.

- 같은 `surface_id`로 다시 호출하면 캔버스는 기존 surface를 지우고(`deleteSurface`) 새 payload로 다시 만든다. A2UI는 같은 `surfaceId`의 `createSurface`를 오류로 처리하기 때문이다. 입력 중이던 폼 값은 남지 않는다.
- 각 메시지의 `version`은 `"1.0"`이다(`"v1.0"` 아님). `version`이 없으면 거부된다.
- 컴포넌트 id는 식별자 문자만 쓴다(UAX #31). `submit-label`처럼 하이픈이 든 id는 거부된다.
- 메시지 목록 중 하나라도 검증에 실패하면 목록 전체가 적용되지 않는다.
- 카탈로그는 A2UI 기본 카탈로그(`catalogId`: `https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json`)다. 단 외부 URL을 불러오거나 여는 `Image` · `Video` · `AudioPlayer` 컴포넌트와 `openUrl` 함수는 뺀다. 이것을 쓰면 캔버스가 그 카드에 오류를 보인다. 지금은 백엔드가 A2UI 내용을 검사하지 않으므로 도구 결과는 성공이다.

도구 설명에 위 규칙을 적는다.

결과:

- 성공: `{ "surface_id": "...", "status": "created" | "updated" }`
- 실패: payload 검증 오류를 설명하는 오류 결과. Agent가 고쳐서 다시 호출할 수 있도록 원인을 구체적으로 적는다.

저장값: 세션의 SurfaceStore는 surface마다 `{"id", "kind", "title", "payload", "layout", "revision", "input"}`를 저장한다. `layout`은 `render_ui`가 받은 값이다. 같은 id를 `layout` 없이 다시 그리면 이전 `layout`을 그대로 둔다. 한 번도 받지 않았으면 없다. `surface:changed`와 `canvas.Service.Surfaces`가 이 값을 보낸다.

- `revision`은 SurfaceStore가 쓰기마다 1씩 늘려 붙이는 수다. 세션 안의 모든 surface가 한 수열을 나눈다. 프론트엔드는 같은 `id`에서 `revision`이 가장 큰 값을 남긴다.
- `input`은 폼 상태다. `request_input`이 그린 surface에만 있다(§5.2). `render_ui`가 그린 surface에는 없다.

### 5.2 `request_input`

A2UI 폼을 띄우고 사용자가 제출하거나 취소할 때까지 기다린다.

입력:

| 필드 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| `surface_id` | string | 예 | 폼을 띄울 surface 식별자 |
| `title` | string | 아니요 | 카드 제목 |
| `payload` | array | 예 | 입력 컴포넌트를 포함한 A2UI v1.0 메시지 목록(§5.1과 같은 규칙) |
| `timeout_seconds` | integer | 아니요 | 대기 제한 시간. 기본값은 3300초(55분)다. Claude Code 서버별 `timeout`(1시간)보다 짧게 잡아서 메타몽이 먼저 `timeout` 결과를 돌려준다. 1~3300만 받는다. 범위 밖이면 오류 결과 |

결과:

- 제출: `{ "status": "submitted", "values": { ... } }`. 입력 필드가 없어도 `values`는 `{}`로 항상 있다
- 취소: `{ "status": "cancelled" }` (사용자 취소 또는 세션 종료)
- 시간 초과: `{ "status": "timeout" }`

규칙:

- 제출, 취소, 시간 초과 뒤에는 폼을 읽기 전용으로 바꾼다. 같은 폼을 두 번 제출할 수 없다.
- 폼 surface의 `input`은 그릴 때 `waiting`이다. 요청이 끝나면 SurfaceStore가 같은 `revision`의 `input`을 `submitted` · `cancelled` · `timeout`으로 바꾸고 `input:closed`를 보낸다. `revision`은 바꾸지 않는다. 그 사이 같은 `surface_id`가 다시 그려졌으면(`revision`이 다르면) 저장값을 바꾸지 않는다. 그래서 앱 화면을 다시 불러와도 끝난 폼은 읽기 전용이다.
- 프론트엔드는 `input`이 `waiting`인 폼만 입력을 받는다. 카드에 취소 버튼을 두고 누르면 `form:cancel`을 보낸다. A2UI 버튼의 `action`(`event`)을 받으면 `form:submit`을 보낸다. 끝난 폼은 입력과 버튼을 막고 결과(제출됨 · 취소됨 · 시간 초과)를 보인다.
- 같은 `revision`의 `input:closed`와 `waiting` 저장값이 순서 없이 오면 끝난 상태를 남긴다.
- 같은 `surface_id`로 대기 중인 요청이 있으면 이전 요청은 `cancelled`로 끝낸다. 이전 · 나중은 폼 surface의 revision으로 정한다. 두 요청이 동시에 와도 화면에 남은 폼(revision이 큰 쪽)이 대기한다.
- 폼 제출은 A2UI 버튼의 `event` action으로 받는다. 입력값은 바인딩(`{"@path": ...}`)이 풀린 `action.context`를 `values`로 돌려준다. `functionCall` action은 제출하지 않는다.
- MCP elicitation은 쓰지 않는다. Claude Code가 elicitation 입력 창을 터미널에 띄우기 때문에 캔버스 폼으로 대신할 수 없다.

### 5.3 공통 규칙

- 토큰이 없거나 틀린 요청은 거부한다.
- 토큰 값은 로그에 남기지 않는다.
- 요청 본문은 8 MiB까지다. 넘으면 HTTP 413으로 거부한다.
- 입력 스키마 위반(필수 필드 누락, 타입 오류)과 payload 검증 실패는 원인을 적은 오류 결과(`isError`)로 돌려준다. 예상하지 못한 내부 오류도 오류 결과지만, 경로 같은 내부 정보는 적지 않는다.
- `kind`가 `"vega-lite"`이면 백엔드가 저장하기 전에 payload를 검사한다. JSON 객체가 아니거나 어디든 `url` 키가 있으면 저장하지 않고 오류 결과를 돌려준다. 오류에는 `url` 키의 위치(예: `data.url`)를 적는다. 캔버스도 그리기 전에 같은 검사를 한 번 더 한다.
- Payload 안의 스크립트, 임의 HTML, 외부 URL 로딩은 렌더링하지 않는다. A2UI는 외부 URL을 쓰는 컴포넌트 · 함수를 뺀 카탈로그로 그린다(§5.1).
- 도구 설명에 `surface_id` 사용 규칙을 적는다. 예: "같은 화면을 갱신할 때는 같은 `surface_id`를 다시 쓴다."

## 6. 보안

- 캔버스는 코드를 실행하지 않는다. A2UI와 Vega-Lite만 데이터로 해석한다.
- Vega-Lite spec이 외부 데이터 URL을 불러오지 못하게 막는다. 데이터는 spec 안에 포함된 값만 허용한다.
- 캔버스 렌더링 코드는 Wails의 Go 바인딩을 호출하지 않는다. 폼 제출 · 취소만 정해진 이벤트(§4.5)로 백엔드에 전달한다.
- MCP 서버는 `127.0.0.1`에만 바인딩한다.
- 세션 토큰은 세션마다 새로 만든다. 세션 종료 후에는 무효다.
- 임시 MCP 설정 파일은 권한 `0600`으로 만들고, 세션 종료 때 삭제한다. 이 파일에는 토큰 값 없이 `${METAMONG_MCP_TOKEN}` 참조만 들어간다. 임시 hook 설정 파일도 같다. 이 파일은 `$METAMONG_MCP_TOKEN` 참조만 담는다.
- Hook 경로(`/hooks/<event>`)도 MCP와 같은 토큰 검증을 거친다. 요청 본문에서는 `transcript_path`만 꺼내고 로그에 남기지 않는다(§4.4).
- transcript 경로는 §4.6의 조건을 통과한 것만 연다. 대화 화면에는 글과 도구 이름만 보낸다.
- `SessionService`는 agent를 띄울 수 있다. 경로를 받지 않고 작업 폴더는 `~/.metamong`으로 고정이다. 폴더 검사와 설정 파일 경고는 §4.2를 따른다. 다시 열기는 `exited` 세션 ID만 받는다. 명령줄과 환경변수는 Go만 만든다.
- 토큰 환경변수 이름에 Claude Code가 자격 증명으로 취급하는 이름을 쓰지 않는다. 예: `ANTHROPIC_AUTH_TOKEN`. 이런 이름은 원격 `headers`에서 빈 값으로 처리된다.
- 메타몽 MCP 서버가 사용자의 다른 MCP 서버와 함께 로드되므로, 서버 이름 `metamong`이 기존 설정과 겹치지 않는지 실행 전에 확인한다.

## 7. 범위

### 포함

- Claude Code 여러 세션 실행, 세션 탭, 터미널 표시
- transcript 기반 대화 화면과 입력창(§4.6)
- MCP 도구 `render_ui`, `request_input`
- A2UI와 Vega-Lite 렌더링
- `surface_id` 기반 갱신과 누적
- Agent 상태 표시(참고용, §4.4)
- macOS 빌드

### 제외

- HTML/JS 등 코드 실행 렌더링
- 지난 대화 기록(history) 화면. 닫은 세션은 되살리지 않는다(§4.8)
- 대화 화면에서 모델 · 권한 모드 고르기. 필요하면 터미널의 `/model` 등을 쓴다
- 대화 화면의 실시간 글자 스트리밍. transcript에 쓰인 단위로만 보인다
- 대화 화면에서 권한 확인에 답하기. 터미널에서 답한다
- 작업 폴더 고르기. 작업 폴더 밖 파일을 읽거나 쓰면 Claude Code가 권한을 묻는다
- Claude Code 외 agent
- Linux, Windows
- 캔버스 변경 이력(이전 `revision`) 보존. 최신 상태만 저장한다(§4.8)
- 코드 서명과 공증 자동화 (필요하면 별도 작업으로 정한다)

### 확장 지점

- `AgentLauncher` 구현체 추가로 다른 agent를 지원한다.
- `PTY` 구현체 추가로 다른 OS를 지원한다.

### 데이터 소스 (MVP)

메타몽은 Prometheus · Loki · Tempo 같은 데이터 소스에 직접 연결하지 않는다. agent가 자기 MCP 서버로 조회하고, 결과를 Vega-Lite `data.values`나 A2UI 데이터 모델에 inline으로 넣어 보낸다. 차트는 보낸 시점의 스냅샷이다.

### MVP 이후 방향: 화면 배치 파일과 mod

MVP가 끝난 뒤 별도 절로 설계한다. 지금 정한 것은 아래 방향뿐이다. 세부 형식 · 승인 화면 · 제한값은 설계 때 정한다.

| 층 | 내용 | 코드 실행 | 사람 승인 |
| --- | --- | --- | --- |
| 화면 배치 파일 | 화면 칸 배치를 정하는 JSON 파일. 카드 하나의 `layout`(§5.1)과 다르다. 칸에는 mod나 캔버스(일회성 `render_ui` 카드 영역)를 둔다 | 없음 | 필요 없음 |
| 선언형 mod | A2UI 또는 Vega-Lite 정의 + 데이터 소스 이름 + 쿼리 + 갱신 주기 | 없음 | 처음 켤 때 쿼리와 주기를 확인 |
| custom mod | JS 코드. sandbox iframe 안에서만 실행 | 있음 | 새로 만들거나 바뀔 때마다 diff를 보고 승인 |

- 실시간 갱신은 백엔드가 맡는다. 주기마다 쿼리를 보내고 결과를 A2UI `updateDataModel`이나 Vega 데이터셋 교체로 넣는다.
- 데이터 소스(URL, 인증 정보)는 사용자만 등록한다. 인증 정보는 백엔드만 가진다. mod는 등록된 소스 이름만 참조한다.
- 두 mod 모두 외부로 직접 요청하지 않는다. 백엔드 프록시를 거치고, 프록시는 등록된 소스에만 보낸다.
- custom mod는 Go 백엔드 · 파일 · Wails 바인딩에 접근하지 못한다. 위 "제외"의 "코드 실행 렌더링"은 이 sandbox 경로로만 풀린다.
- 최소 갱신 주기와 동시 쿼리 수를 제한해 데이터 소스 부하를 막는다.
- 캔버스 카드를 "mod로 저장"해 선언형 mod로 승격하는 경로를 둔다.
- mod와 화면 배치 파일은 설정 폴더에 파일로 둔다. 파일 오류가 나면 마지막 정상 버전을 유지한다.
- 구현 순서: 선언형 mod를 먼저 만들고 custom mod는 그 뒤에 만든다.

## 8. 완료 기준

1. 새 세션을 열면 Claude Code가 뜨고, 메타몽 MCP 도구 2개가 자동으로 연결된다. 사용자가 설정 파일을 직접 수정하지 않는다.
2. Agent가 `render_ui`로 Vega-Lite 차트를 그리면 캔버스에 카드가 뜬다.
3. 같은 `surface_id`로 다시 호출하면 새 카드가 생기지 않고 기존 카드가 갱신된다. 새 `surface_id`는 새 카드를 추가한다.
4. Agent가 `request_input`으로 A2UI 폼을 띄우고 사용자가 제출하면, 제출값이 도구 결과로 agent에게 전달된다.
5. 사용자가 폼을 취소하거나 시간이 초과되면 agent는 `cancelled` 또는 `timeout` 결과를 받는다. Agent가 멈춘 상태로 남지 않는다.
6. 토큰 없이 MCP 서버를 호출하면 거부된다.
7. 잘못된 payload를 보내면 agent가 원인을 알 수 있는 오류 결과를 받는다. 캔버스는 깨지지 않는다.
8. 세션을 끝내면 Claude Code 프로세스, MCP 서버, 임시 설정 파일이 모두 정리된다.
9. 터미널 창 크기를 바꾸면 PTY 크기도 함께 바뀐다.
10. Agent가 일하는 중, 권한 확인이나 폼 입력을 기다리는 중, 응답을 끝낸 상태, 종료된 상태가 앱에 표시된다(§4.4).
11. 새 세션 버튼으로 세션을 여러 개 열고 탭으로 오갈 수 있다. 한 세션을 닫거나 agent가 끝나도 다른 세션은 그대로 동작한다.
12. 입력창에 쓴 여러 줄 글이 한 번에 agent에게 전달되고, 사용자 메시지와 agent 답, 도구 호출이 대화 화면에 나타난다.
13. 끝난 세션을 다시 열면 같은 탭에서 이전 대화를 이어 간다.
14. 사용자가 카드를 끌어 옮기고 크기를 바꿀 수 있고, 앱을 다시 열어도 그 배치가 남는다(§4.9).

## 9. 조사 결과 (2026-11-18)

| 항목 | 결과 | 출처 |
| --- | --- | --- |
| Wails | v3.0.0 stable 출시(2026-10-26), 최신 v3.1.0(2026-11-01). Go 1.26 이상 필요. v2도 유지보수 중(v2.17.1) | github.com/wailsapp/wails/releases |
| A2UI | 프로토콜 v1.0이 현재 버전(2026-06-08). 웹 렌더러 `@a2ui/lit`, `@a2ui/react`, `@a2ui/web_core` 0.15.0. `@a2ui/catalog-vegachart`는 npm 미배포 | a2ui.org/specification, github.com/a2ui-project/a2ui |
| `--mcp-config` | `type: "http"`, `url`, `headers` 형식. `headers`와 `url`에서 `${VAR}` 확장 지원. 기존 MCP 설정에 추가로 로드됨 | code.claude.com/docs/en/mcp, code.claude.com/docs/en/cli-reference |
| 제한 시간 | `MCP_TOOL_TIMEOUT` 기본값은 약 28시간. 서버별 `timeout`(ms)이 우선함. HTTP idle timeout 기본 5분(`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`). 2분 뒤 자동 백그라운드 전환(`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`) | code.claude.com/docs/en/mcp |
| Go SDK | `modelcontextprotocol/go-sdk` v1.8.0(2026-09-14). 대안 `mark3labs/mcp-go` v1.5.0 | github.com/modelcontextprotocol/go-sdk |
| Hooks | `type: "http"` hook은 이벤트 JSON을 POST한다. `headers`는 `allowedEnvVars`에 적은 변수만 `$VAR`로 확장한다. 2xx 빈 본문은 성공(결정 없음), 연결 실패와 2xx 아닌 응답은 막지 않는 오류다. `PermissionRequest`는 권한 확인 창이 뜰 때 바로 온다. `Notification` `permission_prompt`는 약 6초 늦다. `--settings`는 파일 경로나 JSON 문자열을 받고 같은 키만 덮어쓴다. hook 항목은 설정 단계끼리 합쳐진다 | code.claude.com/docs/en/hooks, code.claude.com/docs/en/cli-reference |

## 10. 남은 확인 항목 (spike)

2026-11-18에 작은 프로토타입으로 확인했다. Claude Code 2.1.327, Wails v3.1.0, `@a2ui/web_core` 0.15.0 기준이다.

- [x] PTY 출력 처리량과 묶음 주기. 실제 Wails 창에서 20MB `cat`을 묶지 않고 보내면 UI가 최대 840ms 멈췄다. 4·8·16ms로 묶으면 모두 frame max 28ms 이하였다. 16ms에 256KiB 조기 flush를 붙인 설정이 frame p95 20ms로 가장 좋았다(§4.1). 사람이 느끼는 타이핑 에코 지연은 측정하지 않았다
- [x] `MessageProcessor`에 로컬 JSON만 넣어 렌더링된다. `action` 콜백의 `context`에 `{"@path": ...}`가 누른 시점의 값으로 채워져 온다
- [x] 대화형 모드에서 `--mcp-config`가 동작한다. `${METAMONG_MCP_TOKEN}` 헤더 확장도 동작한다
- [x] `--allowedTools`로 권한 확인 창이 생략된다. 사용자 권한 모드가 `auto`면 이 플래그가 없어도 창이 뜨지 않으므로 확인할 때는 `--permission-mode default`를 붙인다
- [x] `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0`이면 135초 대기도 포그라운드에 남는다. 설정하지 않으면 약 2분에 백그라운드로 넘어가고 결과 없이 턴이 끝난다. 5분을 넘는 대기에서 `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT=0`이 동작하는지는 아직 확인하지 않았다
- [x] `.mcp.json` 승인 창과 신뢰 폴더 창은 사용자가 답할 때까지 시작을 막는다. 사용자가 터미널에서 답하게 둔다(§4.2)
- [x] Wails v3 문서. v3.0.0은 Stable이고 macOS 데스크톱이 호환 보장 범위다. `wails3 task darwin:package:dmg`로 `.app`(ad-hoc 서명)과 `.dmg`가 만들어진다. `darwin:sign`과 `darwin:package:dmg`는 모두 번들을 다시 만드는 `package`에 의존하므로, 배포용 서명은 `darwin:sign:notarize` 다음 `darwin:create:dmg` 순서로 돌리는 별도 task가 필요하다. Developer ID 서명은 확인하지 않았다
- [x] 대화형 모드에서 `--settings`로 넘긴 `http` hook이 `127.0.0.1` 서버에 닿고 `$METAMONG_MCP_TOKEN` 헤더 확장이 동작한다. `UserPromptSubmit`과 `Stop`이 맞는 토큰과 함께 왔다. `SessionStart` `http` hook은 시작 때도 `/clear` 뒤에도 오지 않았다
- [x] 대화형 모드의 hook 본문에 `transcript_path`가 온다. 절대 경로이고 `~/.claude/projects/<인코딩된 작업 폴더>/<session_id>.jsonl` 꼴이다. `/clear` 뒤에는 새 `session_id`와 새 파일로 바뀐다. 앱을 Claude Code 세션 안에서 띄워 `CLAUDECODE` · `CLAUDE_CODE_*`가 물려 들어가면 hook은 경로를 주지만 파일은 생기지 않았다(§4.2)
- [x] transcript JSONL의 현재 모양. `user` · `assistant` 줄은 `uuid`와 `message.content`(문자열 또는 블록 배열)를 가진다. 그 밖에 `api-request-blob`(`message`가 있음), `attachment`, `system`, `ai-title`, `mode` 같은 줄이 섞인다. 슬래시 명령은 `isMeta` 줄과 `<command-name>`으로 시작하는 사용자 줄로 남는다. 짧은 응답에서 줄 수는 0.4초 안에 늘었고 `Stop` 뒤 1.5초 사이에도 5줄이 더 붙었다. 도구를 쓰는 응답은 확인하지 않았다
- [x] 대화형 Claude Code가 bracketed paste로 받은 두 줄을 한 메시지로 넣고, 뒤의 `\r`로 제출한다. `UserPromptSubmit`이 한 번만 왔다
- [x] `--resume <id>`가 대화형 모드에서 대화를 잇는다. `session_id`와 transcript 파일이 처음 세션과 같다
- [ ] 도구를 쓰는 응답에서 `tool_use` · `tool_result` 블록 모양과 쓰이는 시점. 대화 화면 구현 중에 확인한다
