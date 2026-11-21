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
| D21 | 캔버스 페이지 | 세션 캔버스를 페이지(탭) 여러 개로 나눈다. Agent가 `render_ui` · `request_input`의 `page`로 페이지를 만든다. 사용자는 탭을 고르기만 한다 | 대시보드와 목록, 세부 화면을 한 그리드에 쌓으면 캔버스가 길어진다. 페이지를 Agent만 만들면 도구 인자 하나로 끝나고, 사용자가 만든 빈 페이지를 저장할 곳이 필요 없다 |
| D22 | 세부 패널 | `render_ui`의 `display: "panel"`로 그리드에 보이지 않는 surface를 그린다. A2UI `event` action `open`이 그 surface를 캔버스 오른쪽 패널에 연다. 여는 동작은 캔버스 안에서 끝나고 백엔드와 Agent로 가지 않는다 | 표 행을 눌러 세부 내용을 보는 흐름을 Agent 왕복 없이 만든다. Agent가 행마다 세부 surface를 미리 그리므로 바로 열린다 |
| D23 | 캔버스 동작 메시지 (2단계) | A2UI 동작을 정해진 꼴의 요청 초안으로 만든다. 사용자는 터미널의 일반 입력창에 붙여 넣고 전송한다. 자동 전송은 안전한 전달 경로 검증 뒤에 검토한다 | 캔버스 클릭이 터미널 권한 확인에 입력을 보내지 않아야 한다 |
| D24 | 앱 안 로그인 · 초기 설정 | 로그인 · 폴더 신뢰 · MCP 첫 승인을 터미널이 아니라 대화 화면의 카드로 처리한다. 1단계는 로그인이다. `claude auth status`로 확인하고 `claude auth login`을 짧게 띄워 브라우저 로그인을 기다린다. 2단계는 `.mcp.json` 서버 승인이다. 결정을 앱이 저장하고 `--settings`의 `enabledMcpjsonServers` · `disabledMcpjsonServers`로 넘긴다. 3단계는 폴더 신뢰다. 사용자가 카드에서 신뢰하면 앱이 Claude를 띄우기 전에 Claude Code 사용자 설정 파일의 `projects["<작업 폴더>"].hasTrustDialogAccepted`를 `true`로 쓴다 | 채팅 앱에서 Claude의 터미널 화면을 열어 설정하게 하는 것은 좋은 경험이 아니다. 두 명령과 두 설정 키는 Claude Code 문서에 있는 계약이다. 신뢰 키는 Claude Code가 신뢰가 필요할 때 안내하는 설정 방법이다 |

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

   아래 선택 플래그는 `--settings` 뒤, `--allowedTools` 앞에 붙는다. 값은 코드가 정한 목록에 있는 것만 받고, 모르는 값이면 세션을 시작하지 않는다.

   | 플래그 | 붙는 때 | 허용 값 |
   | --- | --- | --- |
   | `--model` | 모델을 골라 새 세션을 시작하거나 모델을 바꿀 때 | `sonnet`, `opus`, `haiku` |
   | `--resume <id>` | 세션을 다시 열거나 설정을 바꿔 같은 대화를 이어 갈 때(§4.7) | Claude 대화 ID |
   | `--fork-session` | `/fork`, 응답까지 분기처럼 대화를 복사해 새 세션을 열 때. `--resume`과 함께만 붙는다 | 없음 |
   | `--effort` | 추론 수준을 골랐을 때 | `low`, `medium`, `high`, `xhigh`, `max` |
   | `--permission-mode` | 권한 모드를 골랐을 때 | `manual`, `plan`, `acceptEdits` |
   | `--add-dir <path>` | 항상. 단, 첨부 폴더를 만들지 못하면 붙이지 않는다(§4.6). 세션의 첨부 폴더를 Claude가 확인 없이 읽게 한다 | 메타몽이 만든 첨부 폴더 |

   `--allowedTools`는 뒤따르는 위치 인자를 모두 도구 이름으로 받는다. 초기 프롬프트 같은 위치 인자를 넘기려면 `--allowedTools`보다 앞에 둔다.

   Claude Code는 시작할 때 아래 확인 창을 터미널에 띄울 수 있다. 로그인(§4.2.1), `.mcp.json` 서버 승인(§4.2.2), 폴더 신뢰(§4.2.3)는 세션을 시작하기 전에 메타몽이 대화 화면의 카드로 처리한다. 남은 창은 메타몽이 건너뛰지 않는다. 사용자가 터미널에서 답하기 전까지 메타몽 도구는 연결되지 않는다.

   - `~/.metamong`을 처음 열 때의 "이 폴더를 신뢰하는가" 창. 기본 선택은 종료다. Claude Code가 답을 기억하면 다음 세션부터는 뜨지 않는다. 메타몽이 신뢰를 기록하면(§4.2.3) 뜨지 않는다.
   - 작업 디렉터리에 `.mcp.json`이 있을 때의 "New MCP server found in this project" 승인 창. 메타몽은 `~/.metamong`에 `.mcp.json`을 만들지 않으므로, 사용자나 agent가 그 파일을 넣었을 때만 뜬다. 메타몽이 모든 서버의 결정을 `--settings`로 넘기면 뜨지 않는다(§4.2.2).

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

#### 4.2.1 로그인 확인 (D24)

- 새 세션, 다시 열기, 갈라내기, 설정을 바꿔 다시 실행하기는 1단계 전에 `claude auth status`를 실행한다. 작업 디렉터리는 `~/.metamong`이고 제한 시간은 15초다. 종료 코드 0이면 로그인된 것이고, 1이면 로그인되지 않은 것이다. 출력 내용(계정 · 조직 정보)은 읽지 않고 로그에 남기지 않는다.
- 로그인되지 않았으면 세션을 시작하지 않고 `login_required` 오류를 돌려준다. 다른 종료 코드나 실행 실패는 기존 시작 실패와 같다. 이미 실행 중인 세션은 그대로 둔다.
- 앱을 열 때 프론트엔드는 `SessionService.LoginStatus()`로 로그인 상태를 묻는다. 로그인되지 않았으면 빈 화면의 "새 세션" 버튼 대신 로그인 카드를 보인다. 세션이 열려 있으면 앱을 열 때는 카드를 보이지 않는다. 세션 시작이 `login_required`로 실패하면 오류 창 대신 로그인 카드를 보인다. 세션이 열려 있으면 카드는 주 영역 위에 뜨고, 사용자가 닫을 수 있다.
- 로그인 카드의 버튼은 `SessionService.StartLogin()`을 부른다. Go는 `claude auth login`을 PTY 없이 자식 프로세스로 띄운다. 이 명령이 브라우저를 열고 로그인 완료를 기다린다. 한 번에 하나만 띄운다. 이미 떠 있으면 아무것도 하지 않는다.
- Go는 그 출력에서 `https://` 로그인 주소를 찾으면 `login:changed`의 `url`로 알린다. 카드는 "브라우저가 열리지 않았으면" 아래에 그 주소를 여는 버튼을 보인다. 주소의 호스트가 `claude.com`, `claude.ai`, `anthropic.com`이나 그 하위 도메인이 아니면 알리지 않는다.
- 브라우저가 코드를 보여 주는 로그인 방식이면 사용자는 카드의 입력칸에 코드를 붙여 넣는다. `SessionService.SubmitLoginCode(code)`는 그 코드에 줄바꿈을 붙여 자식 프로세스의 표준 입력에 쓴다. 코드는 공백 없는 출력 가능한 ASCII 1–512자만 받고, 로그와 오류 메시지에 남기지 않는다.
- 자식 프로세스가 끝나면 `claude auth status`를 다시 실행해 결과를 정한다. 로그인되었으면 `done`, 아니면 `failed`다. `SessionService.CancelLogin()`은 자식 프로세스 그룹을 끝내고 `cancelled`로 알린다. 앱을 끝낼 때도 자식 프로세스 그룹을 끝낸다.
- 프론트엔드는 `done`을 받으면 로그인 카드를 닫는다. 로그인 카드를 연 동작이 세션 시작이었으면 그 동작을 다시 하지 않는다. 사용자가 다시 누른다.

#### 4.2.2 `.mcp.json` 서버 승인 (D24)

- 로그인 확인(§4.2.1)을 통과한 뒤 같은 네 동작은 `~/.metamong/.mcp.json`의 `mcpServers` 키(서버 이름)와 서버마다의 설정을 읽는다. 파일이 없거나 `mcpServers`가 없으면 승인할 서버가 없다. 1 MiB보다 크거나, 최상위가 JSON 객체가 아니거나(`null` 포함), `mcpServers`가 객체가 아니면 세션을 시작하지 않고 `mcp_config_invalid` 오류를 돌려준다.
- 메타몽은 서버마다 사용자의 결정(허용 · 허용 안 함)을 그 서버 설정의 지문(설정 JSON을 공백 없이 줄인 바이트의 SHA-256)과 함께 사용자 설정 디렉터리의 `metamong/mcp-approvals.json`에 저장한다(모드 0600). Agent의 작업 디렉터리 밖에 두어 agent가 자기가 넣은 서버를 스스로 승인하지 못하게 한다. 서버 설정이 바뀌어 지문이 다르면 결정이 없는 것으로 보고 다시 묻는다. 이미 허용한 이름에 agent가 다른 명령 · 주소를 넣어도 묻지 않고 실행되지 않게 하기 위해서다.
- 결정이 없는 서버가 하나라도 있으면 세션을 시작하지 않고 `mcp_approval_required` 오류를 돌려준다. 이미 실행 중인 세션은 그대로 둔다. 확인한 뒤 Claude를 띄우기 직전에 다시 읽었을 때 결정이 없는 서버가 생겼어도 같은 오류로 시작하지 않는다.
- `mcp-approvals.json`이 JSON으로 읽히지 않으면 세션을 시작하지 않고 `mcp_approvals_invalid` 오류를 돌려준다. 사용자가 파일을 지우거나 고치면 다시 묻는다.
- 사용자 설정 디렉터리를 찾지 못해 저장소를 열 수 없으면 메타몽은 승인을 묻지 않는다. 경고 로그를 남기고 결정을 넘기지 않으므로 Claude가 자기 터미널 승인 창(§4.2)에서 묻는다. 이때 `PendingMCPServers()`는 빈 목록을 돌려준다.
- 프론트엔드는 이 오류를 받으면 오류 창 대신 MCP 승인 카드를 보인다. 로그인 카드가 떠 있으면 로그인 카드만 보인다. 카드는 `SessionService.PendingMCPServers()`로 결정이 없는 서버 이름을 받아 서버마다 "허용"과 "허용 안 함" 버튼을 보인다. 서버 이름은 글자로만 그린다. 서버 설정(명령 · 주소)은 보이지 않는다.
- 버튼은 `SessionService.DecideMCPServer(name, enabled)`를 부른다. 지금 `.mcp.json`에 있는 이름만 받고, 아니면 `unknown_mcp_server` 오류를 돌려준다. 결정은 그 순간 `.mcp.json`에 있는 설정의 지문에 묶인다. 결정이 실패하면 카드는 오류를 보이고 목록을 다시 읽는다. 결정이 없는 서버가 남지 않으면 카드를 닫는다. 카드를 연 동작은 다시 하지 않는다. 사용자가 다시 누른다.
- 세션을 시작할 때 `.mcp.json`에 있는 서버의 결정을 `--settings` 파일의 `enabledMcpjsonServers` · `disabledMcpjsonServers`로 넘긴다. `.mcp.json`에 없는 이름은 넘기지 않는다.
- 저장된 결정은 사용자가 지울 때까지 남는다. 앱 안에서 결정을 바꾸는 화면은 아직 없다.

#### 4.2.3 작업 폴더 신뢰 (D24)

- 로그인 확인(§4.2.1)을 통과한 뒤, `.mcp.json` 서버 승인(§4.2.2) 전에 같은 네 동작은 Claude Code가 작업 디렉터리를 신뢰하는지 본다.
- 확인하는 파일은 Claude Code 사용자 설정 파일이다. `CLAUDE_CONFIG_DIR`가 있으면 그 안의 `.claude.json`, 없으면 `~/.claude.json`이다. `CLAUDE_CODE_CUSTOM_OAUTH_URL`이 있으면 파일 이름은 `.claude-custom-oauth.json`이다. Claude Code 2.1.329가 쓰는 경로와 같다.
- 그 파일의 `projects`에서 작업 디렉터리의 실제 경로(심볼릭 링크를 푼 경로)나 그 위 폴더의 항목이 `hasTrustDialogAccepted: true`이면 신뢰한 것이다. Claude Code 2.1.329도 git 저장소 밖의 폴더를 이렇게 판정한다. 파일이 없으면 신뢰하지 않은 것이다.
- 신뢰하지 않았으면 세션을 시작하지 않고 `folder_trust_required` 오류를 돌려준다. 이미 실행 중인 세션은 그대로 둔다.
- 파일을 읽을 수 없거나, 64 MiB보다 크거나, 최상위나 `projects`가 JSON 객체가 아니면 메타몽은 신뢰를 묻지 않는다. 경고 로그를 남기고 세션을 시작한다. Claude가 자기 터미널 신뢰 창(§4.2)에서 묻는다. 사용자 홈 디렉터리를 찾지 못할 때와 `verify:live` 실행에서도 묻지 않는다.
- 프론트엔드는 이 오류를 받으면 오류 창 대신 폴더 신뢰 카드를 보인다. 로그인 카드가 떠 있으면 로그인 카드만 보인다. 신뢰 카드와 MCP 승인 카드 중에서는 신뢰 카드만 보인다. 카드는 Claude가 작업 폴더(`~/.metamong`)의 파일을 읽고, 고치고, 명령을 실행할 수 있다고 알리고 "신뢰" 버튼을 보인다.
- 버튼은 `SessionService.TrustWorkFolder()`를 부른다. 인자는 없다. Go는 작업 디렉터리의 실제 경로 항목에 `hasTrustDialogAccepted: true`만 쓰고 다른 키와 항목은 그대로 둔다. 항목이나 `projects`가 없으면 만든다. 파일이 없으면 권한 `0600`으로 만들고, 있으면 권한을 유지한다. 같은 폴더의 임시 파일에 쓴 뒤 이름을 바꿔 한 번에 바꾼다. 파일이 심볼릭 링크면 링크가 가리키는 파일을 바꾼다. 파일이 위 조건으로 읽히지 않으면 쓰지 않고 `claude_config_invalid` 오류를 돌려준다. 신뢰를 묻지 않는 실행에서는 `folder_trust_unavailable` 오류를 돌려준다.
- 쓰기가 성공하면 카드를 닫는다. 카드를 연 동작은 다시 하지 않는다. 사용자가 다시 누른다. 쓰기가 실패하면 카드는 오류를 보이고 열린 채로 둔다.
- 실행 중인 Claude Code가 같은 순간에 그 파일을 쓰면 한쪽 변경이 사라질 수 있다. 신뢰 기록이 사라지면 다음 시작 때 다시 묻는다.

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
| `PostToolUse`, `PostToolUseFailure` | 현재 `blocked`일 때만 전환한다 | `working` |
| `PermissionRequest` | 권한 확인 창이 뜸 | `blocked` |
| `PreToolUse` | matcher `mcp__metamong__request_input`만 | `blocked` |
| `PreToolUse` | matcher `AskUserQuestion` | `blocked` |
| `Stop`, `StopFailure` | 응답이 끝남. 본문의 `prompt_id`가 있고 마지막 `UserPromptSubmit`의 `prompt_id`와 다르면 이전 응답의 늦은 훅이므로 무시한다 | `done` |
| `Notification` | matcher `idle_prompt`만. 응답 종료 hook이 오지 않았을 때 상태를 복구할 수 있다 | `done` |
| (hook 아님) | agent 프로세스가 끝남 | `exited` |

- 상태가 바뀔 때만 알린다. 같은 상태를 연달아 알리지 않는다.
- `exited` 뒤에 온 hook은 무시한다.
- 이벤트는 URL 경로로만 구분한다. Hook 요청 본문에서 최상위 `transcript_path`를 읽고, 권한 요청은 도구 이름과, Bash면 명령, `Edit`·`Write`·`MultiEdit`면 도구 입력 미리보기도 읽는다(§4.6). 본문은 로그에 남기지 않는다. 본문이 1MiB를 넘거나 JSON이 아니면 상태만 처리한다.
- 대화 훅에서 transcript 경로를 받는다. 현재 기록의 `SessionEnd` 훅에 `reason: clear`가 오면 이전 대화를 숨기고 그 기록의 후속 훅을 무시한다. 새 경로는 `source: clear`인 `SessionStart` 또는 다음 `UserPromptSubmit`에서 받는다(§10).
- 모르는 이벤트 이름은 404로 거부한다.
- 대화에서 사용자가 Bash·`Edit`·`Write`·`MultiEdit` 실행이나 `ExitPlanMode` 계획을 허용·거절하면 원래 훅의 응답으로 해당 결정을 반환한다. 세션 동안 허용 규칙(`updatedPermissions`), 거절 사유(`message`), 계획 승인 때 원래 입력(`updatedInput`)도 같은 응답에 담는다(§4.6). 대기 시간은 최대 60초이고 Claude의 `PermissionRequest` 제한은 75초다. 그 외 훅이나 결정 없이 끝난 훅은 빈 본문의 204로 응답한다.
- 대기 중인 권한·질문 요청 수에는 상한이 없다. 각 요청은 60초 대기 시간으로만 끝난다. 토큰을 가진 쪽은 `claude`와 그 자식 프로세스뿐이고 이들은 이미 사용자 권한으로 실행되므로 개수 상한이 막는 위협이 없다.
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
| `permission:changed` | 세션 ID 문자열 | 대화의 권한·질문 대기 목록이 바뀌었을 때 |
| `login:changed` | `{"state", "url"}`. `state`는 `waiting` · `done` · `failed` · `cancelled`. `url`은 `waiting`일 때 찾은 로그인 주소이고, 없으면 빈 문자열이다 | 로그인 자식 프로세스의 상태가 바뀔 때(§4.2.1) |
| `session:changed` | `{"session_id", "title", "status", "warnings"}`. `title`이 빈 문자열이면 아직 제목이 없는 세션이다. `status`는 §4.4의 값이고, agent를 띄운 뒤 첫 상태가 오기 전에는 `idle`이다. `warnings`는 세션 시작이나 다시 열기 때 찾은 설정 파일의 `~/.metamong` 기준 상대 경로 배열이다. 없으면 빈 배열이다(§4.2) | 세션이 생기거나 제목 · 상태가 바뀌거나 닫힐 때. 닫히면 `status`가 `closed`다 |

프론트엔드에서 Go로 보내는 것:

| 경로 | payload | 하는 일 |
| --- | --- | --- |
| `form:submit` 이벤트 | `{"session_id", "surface_id", "revision", "values"}` | 대기 중 요청을 `submitted`로 끝낸다 |
| `form:cancel` 이벤트 | `{"session_id", "surface_id", "revision"}` | 대기 중 요청을 `cancelled`로 끝낸다 |
| `TerminalService.Write(session_id, data string)` | 키 입력(UTF-8 문자열) | 그 세션 PTY에 쓴다 |
| `TerminalService.Resize(session_id string, cols, rows int)` | 터미널 칸 수 | 그 세션 PTY 크기를 바꾼다. 1–65535 밖이면 오류 |
| `SessionService.New()` | 없음 | 새 세션을 시작하고 새 `session_id`를 돌려준다 |
| `SessionService.NewWithModel(model)` | `sonnet`, `opus`, `haiku` | 선택한 모델로 새 대화형 세션을 시작한다 |
| `SessionService.ChangeModel(session_id, model, effort, fast_mode)` | 대기 중 또는 응답을 완료한 세션, 모델 별칭, 추론 수준, 빠른 모드 설정 | 같은 탭에서 설정을 적용하며 재개 가능한 대화 기록을 이어 간다. 빠른 모드는 Opus에 설정할 수 있으며 실제 사용 가능 여부는 Claude 계정에 따른다 |

채팅 입력창의 모델 버전은 현재 Claude 실행의 status line이 보고한 모델 ID를 우선 표시한다. 이 신호가 없으면 Claude가 마지막 응답에 기록한 모델 ID를 사용한다. 선택한 모델 계열에 해당하는 응답이 아직 없으면 모델 별칭을 표시한다.
| `SessionService.AnswerQuestion(session_id, request_id, answers)` | 질문별 선택한 항목 | 질문 훅에 원래 질문과 검증한 답을 돌려준다 |
| `SessionService.Reopen(session_id)` | 끝난 세션 ID | §4.7 |
| `SessionService.Close(session_id)` | 세션 ID | 세션을 끝내고(§4.3) 탭을 없앤다 |
| `SessionService.DeleteCanvasPage(session_id, page, cards)` | 페이지 이름(기본은 빈 문자열)과 확인한 카드별 ID·revision | 현재 페이지의 카드 목록과 일치하고 대기 중 폼이 없으면 카드들을 삭제한다(§4.10) |
| `SessionService.DeleteCanvasPanel(session_id, panel)` | 확인한 패널의 ID·revision | 전용 패널 surface를 삭제한다(§4.11) |
| `SessionService.Send(session_id, text)` | 입력창의 글. UTF-8, 64KiB 이하 | §4.6의 입력 규칙으로 그 세션 PTY에 쓴다 |
| `SessionService.Permissions(session_id)` | 세션 ID | 현재 대기 중인 권한·질문 요청(도구 이름, Bash 명령 또는 `Edit`·`Write`·`MultiEdit` 입력 미리보기, 질문), 요청 ID와 만료 시각을 읽는다 |
| `SessionService.ResolvePermission(session_id, request_id, decision, reason)` | 세션 ID, 요청 ID, 결정(`allow`, `allow_session`, `deny`), 거절 사유(`deny`일 때만, 500바이트 이하, 빈 문자열이면 없음) | 해당 권한 요청에 한 번 응답한다 |
| `SessionService.SetChatPermissions(session_id, chat)` | 세션 ID, 대화 보기 여부 | 권한 표시 위치를 전환한다. 터미널 보기로 전환하면 미결정을 Claude로 인계한다 |
| `canvas.Service.Surfaces(session_id)` | 세션 ID | 그 세션 SurfaceStore의 surface 저장값 목록(§5.1) |
| `canvas.API.Run(call)` | API 작업 이름, 인자, 세션·surface ID, revision | 등록된 읽기 작업의 결과를 돌려준다(§4.13) |
| `SessionService.List()` | 없음 | 열린 세션 목록(`session:changed` payload 배열) |
| `SessionService.Messages(session_id)` | 세션 ID | 그 세션 대화 화면의 지금 메시지 배열(§4.6). 모르는 세션이면 오류 |
| `SessionService.Fork(session_id)` | 세션 ID | 재개 가능한 대화를 복사한 새 세션을 열고 새 `session_id`를 돌려준다(`/fork`, §4.6) |
| `SessionService.ForkThrough(session_id, message_id)` | 세션 ID, assistant 응답 메시지 ID | 그 응답까지의 대화로 새 세션을 열고 새 `session_id`를 돌려준다 |
| `SessionService.ChangePermissionMode(session_id, mode)` | 세션 ID, `manual` · `plan` · `acceptEdits` | 대기 중 세션을 고른 권한 모드로 같은 탭에서 이어 간다(`/plan`, §4.6) |
| `SessionService.DeleteCanvasCard(session_id, card)` | 확인한 카드의 ID·revision | 세션을 닫지 않고 카드 하나를 삭제한다 |
| `SessionService.UndoCanvasDelete(session_id)` | 세션 ID | 그 세션의 가장 최근 캔버스 삭제를 되돌리고 복원한 surface 목록을 돌려준다 |
| `SessionService.SendTracked(session_id, text, receipt_id)` | `Send`와 같은 글, 프론트엔드가 만든 접수 ID | `Send`처럼 쓰고, 맞는 Claude 훅이 오면 그 접수 ID와 연결해 전송 상태를 알린다 |
| `SessionService.Interrupt(session_id)` | 세션 ID | 세션을 끝내지 않고 Claude의 현재 응답을 중단한다 |
| `SessionService.SearchFiles(session_id, query)` | 세션 ID, 검색어 | 세션 작업 폴더의 일반 파일 상대 경로를 돌려준다(`@` 멘션, §4.6) |
| `SessionService.SaveAttachment(session_id, name, data)` | 세션 ID, 원래 파일 이름, 내용(최대 20MiB) | 세션 첨부 폴더에 새 파일로 저장하고 절대 경로를 돌려준다. 이름에서는 마지막 경로 요소의 안전한 글자만 쓰고 기존 파일을 덮어쓰지 않는다(§4.6) |
| `SessionService.CommandCatalog(session_id)` | 세션 ID | 세션의 Claude 설정 폴더에서 찾은 사용자 명령·스킬 후보를 돌려준다(§4.6) |
| `SessionService.Subagents(session_id)` | 세션 ID | 그 세션에 저장된 하위 에이전트 대화 ID 목록. 최근에 수정한 순서이고 최대 256개다. 더 오래된 대화는 목록에 없다 |
| `SessionService.SubagentMessages(session_id, id)` | 세션 ID, 하위 에이전트 대화 ID | 그 하위 에이전트 대화의 읽기 전용 메시지 배열(크기 제한) |
| `SessionService.MCPServers(session_id)` | 세션 ID | 세션 작업 폴더에서 `claude mcp list`로 MCP 서버 이름과 연결 상태를 읽는다(`/mcp`, §4.6) |
| `SessionService.LoginStatus()` | 없음 | Claude Code에 로그인되어 있는지 돌려준다(§4.2.1) |
| `SessionService.StartLogin()` | 없음 | `claude auth login`을 띄운다. 이미 떠 있으면 아무것도 하지 않는다(§4.2.1) |
| `SessionService.SubmitLoginCode(code)` | 브라우저가 보여 준 로그인 코드 | 떠 있는 로그인 프로세스의 표준 입력에 쓴다. 떠 있지 않으면 `login_not_running` 오류 |
| `SessionService.CancelLogin()` | 없음 | 떠 있는 로그인 프로세스를 끝낸다 |
| `TerminalService.Output(session_id)` | 세션 ID | 메모리의 최근 PTY 출력(최대 1 MiB)과 스트림 위치를 돌려준다(§4.7 터미널 복원) |
| `canvas.API.Register(name, url, query, schema)` | 작업 이름, URL, 쿼리 키 목록, 응답 JSON Schema | 새 읽기 작업을 설정 파일에 저장하고 바로 반영한다. `bearer`는 받지 않고 기존 이름은 덮어쓰지 않는다(§4.13) |
| `canvas.API.Check(name, args)` | 등록된 작업 이름, 인자 | 시험 GET을 보내 연결·응답 스키마 상태만 돌려준다(§4.13) |

- `form:submit` · `form:cancel`의 `session_id` · `surface_id` · `revision`이 대기 중 요청과 맞지 않으면(이미 끝났거나 교체된 폼, 또는 폼을 그린 뒤 대기가 아직 등록되기 전) 요청을 끝내지 않고 로그를 남긴 뒤 같은 세 값으로 `form:rejected`를 보낸다. 받아들이면 프론트엔드는 결과를 `input:closed`로 안다. payload를 등록된 타입으로 디코드하지 못하면 Wails가 이벤트를 전달하지 않고 프론트엔드의 `Events.Emit` 호출을 오류로 끝낸다. 어느 폼인지 모르므로 `form:rejected`는 보내지 않는다. 카드는 보내기 실패로 처리해 잠금을 풀고 오류를 보여 준다.
- 모르는 `session_id`나 이미 끝난 세션에 쓰면 `Write`와 `Send`는 오류를 돌려주고 아무것도 하지 않는다. `Resize`는 시작 중인 세션이면 크기를 기억했다가 첫 크기로 쓴다.
- 위 표는 바인딩된 메서드의 전체 목록이다. 메서드를 추가하면 이 표에도 추가한다.
- 바인딩 서비스는 `canvas.Service`(읽기 전용, 세션별 조회), `canvas.API`(등록된 작업 실행, 앱 설정의 등록·시험 호출), `TerminalService`, `SessionService`다. 어떤 메서드도 경로 · 명령줄 인자 · 환경변수를 WebView에서 받지 않는다(§6).

### 4.6 대화 화면

채팅을 기본 화면으로 확장하는 제안과 도입 기준은 [채팅 중심 Agent 패널 설계](chat-design.md)에 정리한다.

슬래시 메뉴는 입력칸 바로 위에 떠 있는 카드(테두리 · 그림자)로 열리고, 열려도 입력칸 위치를 밀지 않는다. 명령 목록을 불러오지 못하면 그 안내는 열린 카드 맨 위에 보인다. 슬래시 메뉴에서 메타몽 명령과 Claude 사용자 명령·스킬을 구분한다. 로컬 목록은 세션 작업 폴더의 `.claude`와 Claude 설정 루트에서 조회한 후보이며, 선택하면 호출문을 초안에 넣는다. 메타몽 명령과 이름이 충돌하면 메타몽 명령을 우선한다. 추론 수준은 `/effort`로 모델 메뉴에서도 열 수 있다.

입력창 커서가 첫 줄에 있고 명령 메뉴가 닫혀 있을 때 ↑를 누르면 이 대화에서 보낸 이전 메시지를 최근 것부터 차례로 불러온다. 커서가 마지막 줄에 있을 때 ↓는 더 최근 메시지로 돌아가고, 가장 최근을 지나면 불러오기 전에 쓰던 초안을 되살린다. 여기서 첫 줄과 마지막 줄은 화면에 보이는 줄이다. 긴 글이 입력창 너비에서 자동으로 줄바꿈되면 ↑ · ↓는 먼저 그 줄 사이에서 커서를 옮긴다. 불러온 글을 고치면 그 글이 새 초안이 된다.

이미지 붙여넣기, **첨부** 버튼, 입력창으로 파일 끌어 놓기로 파일을 첨부한다. 메타몽은 파일을 세션 첨부 폴더(시스템 임시 폴더의 `metamong-attachments/run-<무작위>/<session_id>`, 권한 0700. `run-` 폴더는 앱을 한 번 실행할 때마다 하나 만든다)에 새 이름으로 저장하고 입력창 위에 첨부 칩으로 표시한다. 보낼 때 메시지 끝에 빈 줄과 `Attached files:` 줄을 붙이고, 그 아래에 첨부 파일의 절대 경로를 한 줄씩 붙인다. 이 줄 덕분에 첨부만 있는 메시지도 `/`로 시작하지 않아 명령으로 읽히지 않고 대기 목록에 넣을 수 있다. Claude는 경로를 보고 파일을 읽는다. 첨부 폴더는 세션을 시작할 때 만들고 `--add-dir`로 넘기며, 세션을 닫거나 앱을 끄면 지운다. 앱이 비정상 종료해 남은 `run-` 폴더는 다음 실행 때 지운다. 실행 중인 앱은 자기 `run-` 폴더의 `.lock` 파일을 잠가 두므로, 잠글 수 있는 폴더는 끝난 실행의 것이다. 방금 시작한 실행은 아직 잠그지 않았을 수 있으므로, 폴더나 `.lock` 파일을 마지막으로 바꾼 지 1분이 지났을 때만 지운다. 파일 잠금을 지원하지 않는 OS에서는 남은 폴더를 지우지 않는다. 첨부 폴더를 만들지 못하면 앱은 그대로 뜨고 첨부만 `attachments_unavailable` 오류를 낸다. 20MiB를 넘는 파일은 첨부하지 않고 이유를 표시한다. 한 세션은 첨부 파일을 100개, 합계 100MiB까지 둔다. 넘으면 `attachment_limit` 오류를 표시한다. 여러 파일 중 일부가 실패하면 실패한 파일마다 이유를 모두 표시한다. 세션이 끝난 뒤 붙여 넣거나 끌어 놓은 파일은 첨부하지 않고 이유를 표시한다. 파일을 저장하는 동안에는 보내기와 대기 목록 추가를 막는다. 보내기에 실패하면 입력한 글과 첨부 칩을 그대로 되살린다.

2,000자 또는 40줄을 넘는 글을 붙여 넣으면 입력창에 넣지 않고 **붙여넣은 글 · N줄** 칩으로 표시한다. 보낼 때 칩의 글을 메시지 끝에 그대로 붙인다. 칩의 삭제 버튼으로 첨부와 붙여넣은 글을 뺄 수 있다. 첨부와 붙여넣은 글은 앱을 다시 시작하면 복원하지 않는다. 대기 목록에 추가하면 경로와 글을 붙인 메시지로 저장한다.

입력창에서 `@`으로 세션 작업 폴더의 일반 파일을 검색해 상대 경로를 초안에 넣는다. 숨김 파일, 심볼릭 링크와 비밀 파일은 검색에서 제외한다. 파일 내용은 읽지 않는다.

`/resume`은 저장된 세션을 선택하도록 세션 목록을 연다. `/fork`는 재개 가능한 대화로 새 세션을 시작하고 새 세션의 캔버스는 비워 둔다(`--resume --fork-session`). `/compact`는 대기 중인 같은 Claude 세션에서 터미널을 열지 않고 바로 실행한다. 대화 기록에서 요약 경계가 확인되면 **대화 요약 완료**를 표시한다. `/clear`는 사용자 확인 뒤 같은 세션에서 터미널을 열지 않고 바로 실행한다. Claude 일반 입력창을 확인할 수 없으면 실행하지 않고 이유를 표시한다. 채팅 기록은 Claude가 새 기록 경로를 보고하면 전환하며 현재 캔버스는 유지한다. `/plan`과 `/permissions`는 대기 중인 세션의 권한 모드 선택을 연다. MCP 서버의 다시 연결, 인증, 켜기·끄기는 앱에서 제공하지 않는다. 빠른 모드를 요청했을 때 Claude의 상태를 확인할 수 없으면 **적용 여부 미확인**으로 표시한다.

채팅에서 **명령어**를 누르거나 입력창에 `/`를 입력하면 기능 이름과 설명을 표시한다. 영문 명령이나 한국어 기능 이름으로 좁힐 수 있다. 클릭하거나 방향키로 이동한 뒤 Enter를 누르면 메타몽 명령은 실행되고 Claude 사용자 명령·스킬은 초안에 들어간다. **명령어** 버튼에서 선택하거나 Esc로 메뉴를 닫으면 작성 중인 글을 보존한다. `/mcp`는 채팅에서 Claude 작업 폴더의 MCP 서버 이름과 연결 상태를 조회한다. 세션에 주입된 메타몽 서버는 앱 제공으로 표시한다. `/model`은 채팅 모델 선택기를 연다. 채팅 명령과 버튼은 터미널 보기로 전환하지 않는다. Claude의 원래 화면은 사용자가 머리말의 **터미널** 보기 버튼을 누를 때만 연다. 대화와 터미널을 한 화면에 함께 여는 설정 패널은 두지 않는다.

`/stop`은 진행 중인 응답을 중단한다. `/new`는 현재 대화를 둔 채 새 세션을 연다. `/terminal`은 현재 세션의 터미널을 연다. `/canvas`는 대화 넓게 보기와 캔버스 함께 보기를 전환한다. 현재 상태에서 실행할 수 없는 명령에는 이유를 표시한다.

탭마다 대화 화면을 둔다. 대화 화면은 transcript를 읽어 그리고, 입력은 PTY로 보낸다. 대화 화면이 없어도 터미널만으로 모든 작업을 할 수 있어야 한다.

보내기를 누르면 내 메시지와 전송 상태를 즉시 표시한다. transcript에 같은 메시지가 도착하면 임시 표시를 교체한다. 확인이 늦어지면 미확인으로 표시하고 자동 재전송하지 않는다. 보내기 실패 시 기존 초안을 복구하거나 복구 버튼을 표시한다. 대화 검색과 최신 위치로 이동을 제공하며, 현재 세션의 초안은 앱 재시작 후에도 복원한다.

대화 보기와 터미널 보기는 각각 검색을 제공한다. Cmd+F는 에이전트 패널이 닫혀 있으면 열고, 현재 보기의 검색 막대를 그 보기의 오른쪽 위에 연 뒤 검색칸에 포커스를 준다. 검색 막대가 이미 열려 있으면 검색어를 전체 선택한다. 검색어를 입력하면 대소문자를 구분하지 않고 일치하는 곳을 모두 강조하고 첫 결과로 이동한다. 현재 결과는 다른 결과와 다르게 강조하고 `현재 / 전체`를 표시한다. 결과가 없으면 **결과 없음**을 표시한다. 검색칸에서 Enter는 다음 결과, Shift+Enter는 이전 결과로 이동하며 막대의 이전·다음 버튼도 같다. 이전·다음 결과로 가는 전역 단축키는 두지 않는다. Esc나 닫기 버튼은 막대를 닫고 강조를 지운 뒤 그 보기의 입력 위치(대화 입력창 또는 터미널)로 포커스를 돌린다. 대화 검색은 화면에 보이는 텍스트 메시지 본문만, 터미널 검색은 화면과 스크롤백에 남은 출력만 대상으로 한다. 보기마다 검색어를 따로 유지한다. 대화 강조는 WebKit의 CSS Custom Highlight API를 쓰며, 이를 지원하지 않는 WebKit에서는 강조 없이 결과로 이동만 한다.

Claude가 작업 중일 때 일반 채팅 초안을 **대기 목록에 추가**할 수 있다. 같은 세션 화면에서 항목을 수정·재정렬·삭제하거나 빈 입력창으로 옮길 수 있다. 응답과 확인 요청을 마친 뒤 **지금 보내기**를 누르면 작성 중인 초안을 유지하며 선택한 메시지를 전송한다. 대기 목록은 WebView를 다시 불러오거나 앱을 다시 시작하면 세션별로 복원되며, 세션을 닫으면 삭제된다. 대기 목록은 입력창 위의 테두리 카드다. 머리줄은 대기 아이콘, **보낼 메시지 대기 목록 · N건**, 펼침 화살표를 보여 주고 처음에는 접혀 있다. 펼치면 항목마다 한 줄 글 칸과 아이콘 버튼(**지금 보내기** · **응답에 끼워 넣기** · **입력창으로** · **위로** · **아래로** · **삭제**)이 한 줄에 놓인다. 아이콘 버튼은 마우스를 올리면 이름을 보여 준다.

Claude Code의 네이티브 대기열은 일반 메시지를 도구 실행이 끝난 직후 같은 턴에 전달할 수 있다. 메타몽의 자동 대기열은 이전 응답 전체가 끝난 뒤 전송해야 하므로 네이티브 대기열에 위임하기 전에 이 동작 차이를 해결해야 한다. [Claude Code 대기열 동작](https://code.claude.com/docs/en/interactive-mode#when-claude-code-sends-what-you-queued)

Claude Channels의 `notifications/claude/channel`은 본문을 일반 입력이 아닌 `<channel>` 이벤트로 전달한다. 공개 계약에는 해당 이벤트의 세션 수신을 증명하는 응답이 정의돼 있지 않다. 이 경로를 자동 대기열에 사용하려면 일반 채팅과 같은 턴 순서와 메시지별 수신 확인을 별도로 입증해야 한다. [Claude Channels 알림 형식](https://code.claude.com/docs/en/channels-reference#notification-format)

직접 전송한 채팅은 Claude의 `UserPromptSubmit` 훅에 같은 내용이 도착하면 대화 기록이 표시되기 전에도 **Claude 수신 확인**을 표시할 수 있다. 기록이 도착하면 기존 임시 말풍선과 교체한다.

제출과 종료 훅이 같은 Claude `prompt_id`를 보고하면 메타몽은 해당 채팅 전송 ID의 응답 종료를 기록한다. 다른 입력의 종료나 유휴 알림은 이 확인을 대신하지 않는다.

Claude가 응답 중이면 대기 목록의 각 항목에 **응답에 끼워 넣기**를 둔다. 누르면 작성 중인 초안을 유지하며 그 메시지를 바로 Claude 터미널로 보낸다. Claude Code가 이 메시지를 네이티브 대기열에 넣고 진행 중인 도구 실행이 끝난 직후 같은 턴에 전달한다고 가정한다(실제 세션에서 확인하지 않음). 사용자가 직접 고르는 전송이므로 위의 자동 대기열 위임 조건에 해당하지 않는다. 응답 종료를 기다리지 않으므로 다음 **지금 보내기**를 잠그지 않는다. 항목은 **지금 보내기**와 같이 Claude 수신 확인을 받으면 목록에서 사라지고, 확인 전에는 다시 보내지 않는다. 확인 요청이 열려 있거나 직전 메시지의 수신을 확인하는 중이면 버튼은 보이지만 누를 수 없다.

대기 목록에서 연속으로 보낼 때는 직전 대기 요청의 응답 종료가 확인될 때까지 **지금 보내기**를 잠근다. 활성 세션의 WebView를 다시 불러와도 잠금은 유지한다. 수동 입력이 필요하면 항목을 입력창으로 옮길 수 있다.

수신 여부를 확인할 수 없으면 Claude가 대기 중일 때 **수신 확인 중단**으로 해당 항목의 잠금을 풀 수 있다. 수신을 확인했지만 종료 신호가 오지 않은 경우에는 앱이 완료 상태일 때 **종료 확인 중단**으로 남은 목록의 잠금을 풀 수 있다. 두 동작 모두 메시지를 전송하지 않으며, 사용자가 대화 기록을 확인하고 다음 전송을 결정한다.

같은 세션의 PTY 쓰기는 순서대로 처리한다. 채팅 입력의 붙여넣기와 제출 사이에는 다른 채팅 입력, 터미널 키 입력, 중단 키가 들어오지 않는다.

응답에서 코드 펜스는 테두리 있는 코드 카드로 표시한다. 카드 머리줄 왼쪽에 펜스의 언어 이름을, 오른쪽에 **코드 복사**와 **줄바꿈** 아이콘 버튼을 둔다. 지원 언어는 구문을 강조하고, 해당 코드만 복사하거나 화면 너비에 맞게 줄바꿈할 수 있다. 복사하면 버튼이 체크 아이콘과 "복사됨"(실패하면 "복사 실패")으로 바뀐다. 문장 안의 인라인 코드는 테두리 있는 작은 칩으로 표시한다.

사용자 요청별로 미리보기를 제공할 수 있는 성공한 파일 편집을 모아서 답변 아래에 표시한다. 같은 파일을 여러 번 편집하면 편집 건별로 추가·삭제된 줄을 확인할 수 있다. 비교가 복잡한 편집은 변경 전후 텍스트로 표시한다.

Claude 기록의 `Agent` 및 이전 버전의 `Task` 도구 호출은 하위 에이전트 활동으로 표시한다. 결과가 기록되면 성공 또는 실패 상태를 표시한다. **하위 에이전트 대화**에서 현재 세션에 저장된 대화를 ID로 선택해 기록의 마지막 2 MiB에 있는 완성된 메시지를 읽을 수 있다. 선택한 대화를 보는 동안 자동으로 갱신하고 패널을 접거나 다른 탭으로 이동하면 갱신을 멈춘다.

입력칸 아래 도구 줄은 왼쪽에 **첨부**(+) · **명령어**(/) · **파일 선택** 아이콘 버튼과 컨텍스트 사용량 표시를, 오른쪽에 응답 중일 때의 **대기 목록에 추가** 아이콘, 모델 선택, 둥근 **보내기**(위쪽 화살표) 버튼을 둔다. 아이콘 버튼은 마우스를 올리면 이름을 보여 준다.

입력칸 도구 줄의 원형 **컨텍스트 사용량** 표시는 컨텍스트 사용률만큼 채워지고, 마우스를 올리면 사용률과 토큰 한도를 보여 준다. 누르면 **Claude 사용량** 패널이 열려 컨텍스트 사용률, 보고된 5시간·7일 사용률과 초기화 시각, 최근 요청의 입력 토큰 수, **컨텍스트 상세** 버튼을 보여 준다. Esc나 패널 밖 클릭으로 닫힌다. 아직 아무 값도 보고되지 않았으면 원형 표시는 나타나지 않는다. 최근 요청의 입력 토큰 수는 Claude 기록에서 확인할 수 있을 때만 표시하며 캐시 읽기와 생성에 사용한 입력을 포함한다.

`/context`와 **컨텍스트 상세**는 대기 중인 같은 Claude 세션에서 터미널을 열지 않고 `/context`를 실행한다. Claude 일반 입력창을 확인할 수 없으면 실행하지 않고 이유를 표시한다. Claude가 기록에 남긴 컨텍스트 사용량 메타 기록(`## Context Usage`로 시작)은 대화에 **컨텍스트 사용량** 카드로 표시한다. 그 밖의 메타 기록은 표시하지 않는다. `/usage`는 대화 안에 계정 사용량 패널을 연다. 패널은 Claude가 보고한 5시간·7일 사용률과 초기화 시각을 표시하고, 아직 보고된 값이 없으면 **사용량 정보 없음**과 이유를 표시한다. `/fast`는 채팅 모델 선택기의 빠른 모드 설정을 연다.

메타몽에서 선택한 모델, 추론 수준, 빠른 모드 요청은 세션에 저장하고 재개 시 다시 전달한다. 빠른 모드 요청 표시는 Claude에서 실제로 활성화됐는지 확인하기 전까지 요청 상태만 나타낸다.

새로 시작하는 Claude 세션의 임시 설정에는 항상 사용량 status line을 등록한다. 임시 설정은 해당 세션에만 적용되며, 메타몽 세션의 Claude 터미널에서는 사용자가 따로 설정한 status line 대신 메타몽의 것이 쓰인다. 메타몽의 status line은 화면에 아무것도 출력하지 않는다. 대화형 Claude가 보고한 컨텍스트 한도와 사용률을 채팅 입력칸의 원형 표시에 보여 준다. 지원되는 계정에서는 첫 API 응답 이후 5시간·7일 사용률과 초기화 시각도 표시한다. 세션별로 확인된 숫자만 로컬 훅으로 전송하고 누락된 값을 0으로 간주하지 않는다. [Claude Code status line](https://code.claude.com/docs/en/statusline#available-data)

Claude 기록에서 사용량 한도에 걸려 응답하지 못했다는 줄(`isApiErrorMessage`가 참이고 `error`가 `rate_limit`)은 일반 답변 대신 **사용량 한도** 안내로 표시한다. 안내 글은 Claude가 기록한 글 그대로다(예: "You've hit your 5-hour limit · resets 6:10pm (Asia/Seoul)"). 메인 채팅의 마지막 메시지가 사용량 한도 안내이면 그 아래에 **계속** 버튼을 둔다. 누르면 입력창의 초안을 건드리지 않고 `continue`를 일반 메시지로 보낸다. 대기열의 메시지를 보낼 수 있을 때(세션이 `idle`이나 `done`이고 보내는 중인 메시지가 없을 때)만 누를 수 있다. 앱은 한도가 풀리는 시각을 따로 확인하지 않는다. 아직 한도에 걸려 있으면 Claude가 새 안내를 기록한다.

앱을 끝낼 때 Claude가 응답 중이던 세션(§4.8의 `interrupted`)을 되살리면, 대화 입력창 위에 "앱을 끝낼 때 Claude가 응답 중이었습니다." 안내와 **다시 열고 이어 하기** 버튼을 둔다. 세션이 `exited`일 때만 보인다. 누르면 세션을 다시 열고(`Reopen`, §4.7) 대화 보기를 그대로 둔다. 다시 연 세션이 `idle`이나 `done`이고 열린 입력 양식이 없으며 터미널에 Claude의 빈 주 프롬프트가 보이면, 입력창의 초안을 건드리지 않고 `Continue from where you left off.`를 일반 메시지로 한 번 보낸다. `idle`만으로는 보내지 않는다. 다시 열 때 Claude가 뜨기 전에 `idle`이 되기 때문이다. 30초 안에 준비되지 않으면 보내지 않고 오류를 보인다. 보내기 전에 세션이 다시 `exited`가 되면 보내지 않는다. 앱은 자동으로 다시 열지 않는다.

`/rewind`는 대화 안에 되감기 목록을 연다. 목록은 메인 대화의 내 메시지 중 바로 앞에 Claude 답변이 있는 것을 최근 순으로 표시한다. 메시지를 고르면 그 앞 답변까지의 대화로 새 탭을 연다(**이 답변까지 새 탭에서 열기**와 같다). 원본 탭은 그대로 두며, 작업 폴더의 파일은 되돌리지 않는다고 목록에 표시한다. 고를 메시지가 없으면 이유를 표시한다.

내 메시지는 오른쪽에 테두리 있는 둥근 말풍선으로, Claude 답변은 왼쪽에 배경과 테두리 없는 본문으로 표시한다. 말풍선에는 메시지 본문(과 접기 버튼)만 들어가고, 기록 시각 · 아이콘 버튼 · 수신 확인 표시는 말풍선 밖 아래에 오른쪽 정렬로 둔다. 메시지 아래의 기록 시각과 아이콘 버튼은 마우스를 메시지에 올리거나 키보드 포커스가 메시지 안에 있을 때 보인다. 답변을 복사하면 그 답변의 결과("복사됨"·"복사 실패")는 계속 보인다. Claude 답변 아래에는 아이콘 버튼을 둔다. **답변 복사**(`aria-label="답변 복사"`)는 답변 원문을 클립보드에 복사하고, 성공하면 체크 아이콘과 "복사됨"으로, 실패하면 "복사 실패"로 이름을 바꾼다. 대화 기록이 있고 Claude 응답이 끝나면 메인 채팅의 답변에서 새 탭 아이콘 **이 답변까지 새 탭에서 열기**(`aria-label`)를 사용할 수 있다. 새 세션은 선택한 답변까지의 대화로 시작한다. 원본 탭과 작업 폴더의 파일을 그대로 보존한다.

`/rewind` 목록에 나오는 내 메시지 아래에는 되감기 아이콘 **이 메시지 전으로 되감기 (새 탭)**(`aria-label`)를 둔다. 같은 조건(대화 기록이 있고 Claude 응답이 끝난 메인 채팅)에서만 표시하고, 누르면 `/rewind`에서 그 메시지를 고른 것과 같이 동작한다. 대화의 내 메시지와 Claude 답변 아래에는 Claude 기록의 `timestamp`로 남긴 시각을 로컬 시:분으로 표시하고, 마우스를 올리면 날짜를 포함한 전체 시각을 보인다. 기록에 올바른 시각이 없으면 표시하지 않는다.

대화의 내 메시지가 10줄 또는 600자를 넘으면 처음 6줄만 보이도록 접고 아래에 **전체 보기**를 둔다. 누르면 전체를 보이고 버튼이 **접기**로 바뀐다. 대화 찾기가 접힌 부분의 결과로 이동하면 그 메시지를 펼친다. 펼침 상태는 화면에만 두며 저장하지 않는다.

대화에 내 메시지(글)가 두 개 이상이면 대화 오른쪽 가장자리에 **내 메시지로 이동** 레일을 둔다. 레일에는 내 메시지마다 짧은 눈금이 하나씩 순서대로 있다. 눈금의 이름은 순서 번호와 메시지의 비어 있지 않은 첫 줄 앞 60자다(넘으면 `…`). 눈금에 마우스를 올리거나 키보드 초점이 가면 그 이름이 눈금 왼쪽에 보인다. 누르면 그 메시지를 화면 위로 스크롤하고 초점을 옮긴다.

채팅 보기일 때 에이전트 패널 머리의 톱니 버튼(**표시 설정**)이 메뉴를 연다. 메뉴는 Esc나 바깥 클릭으로 닫힌다. **글자 크기**(작게 12px · 보통 13px · 크게 15px)와 **대화 폭**(좁게 60자 · 보통 72자 · 넓게 패널 전체)을 고른다. 기본은 둘 다 보통이다. 글자 크기와 대화 폭은 대화 목록과 입력칸에 함께 적용해 둘이 가운데 한 열로 맞춰진다. 고른 값은 브라우저 저장소(`localStorage`)에 앱 전체 설정 하나로 저장하고, 열려 있는 모든 대화에 바로 적용한다. 저장된 값이 목록에 없거나 저장소를 읽을 수 없으면 기본값을 쓴다. 저장에 실패해도 지금 화면에는 적용한다.

Claude가 백그라운드로 돌리는 작업을 transcript에서 읽어 입력칸 위 **백그라운드 작업** 목록에 보인다. 도구 결과의 `toolUseResult`에 `backgroundTaskId`가 있으면(백그라운드 명령) 그 ID로, `status`가 `async_launched`이면(백그라운드 서브에이전트) `agentId`로 작업이 실행 중이 된다. 이름은 그 도구 입력의 `description`이고, 없으면 도구 상세(§4.6), 그것도 없으면 도구 이름이다. 이름은 200바이트까지만 보인다. `<task-notification>`으로 시작하는 사용자 줄의 `<status>`가 `running` · `pending`이 아니면 그 안의 `<task-id>` 작업이 끝난 것으로 본다. 이 줄은 대화에 내 메시지로 보이지 않는다. 성공한 `TaskStop`(입력 `task_id`) · `KillShell`(입력 `shell_id`) 결과가 와도 그 작업이 끝난 것으로 본다. 목록은 실행 중인 작업만 보이고, 없으면 감춘다. 작업 ID가 영문자 · 숫자 · `_` · `-`로 된 64바이트 이하가 아니면 목록에 넣지 않는다. 실행 중인 작업은 100개까지만 기억하고, 넘으면 가장 오래된 것부터 잊는다. 작업마다 **중지** 버튼이 있다. 메타몽은 작업 프로세스를 직접 끝내지 않는다. 누르면 Claude에게 `Stop the background task <ID> with TaskStop.` 메시지를 보낸다. Claude가 응답 중이면 이 메시지를 대기열(§4.6 대기 메시지)에 넣는다. 이 메시지가 대기열에 있거나, 보내는 중이거나, 대화에 내 메시지로 있으면 그 버튼은 **중지 요청함**으로 바뀌고 눌리지 않는다. 대기열에서 지우거나 보내기가 실패하면 다시 **중지**가 된다. 결과 없이 기다리는 도구 호출은 100개까지만 기억하고, 넘으면 가장 오래된 것부터 잊는다.

모델 메뉴는 Claude 훅이 마지막으로 보고한 권한 모드를 표시한다. Claude가 대기 중이면 메뉴에서 수동 확인, 계획, 편집 허용을 골라 같은 탭의 대화를 재개할 수 있다. 요청된 값은 Claude가 보고한 값과 구분한다. `/permissions`도 이 메뉴를 연다.

답변의 Markdown HTTPS 이미지에는 미리보기 버튼을 표시한다. 버튼에 이미지 호스트를 표시하며 사용자가 열었을 때만 외부 요청을 보낸다. 로컬 파일과 그 밖의 URL 방식은 텍스트로 표시한다.

대화 보기는 대화 목록 맨 끝에 회전 표시와 함께 Claude 작업 중, 최근 도구 실행 중, 사용자 응답 대기를 한 줄로 표시한다. 작업 중 표시에는 이번 작업을 시작한 뒤 지난 시간을 초 단위로 붙인다. 시간은 Claude가 작업을 시작할 때 0부터 세고, 확인 대기 중에도 이어서 세며, 작업이 끝나면 지운다. 화면을 다시 불러오면 0부터 다시 센다. 작업 중이거나 응답을 기다리는 동안 입력칸 도구 줄의 보내기 옆에 둥근 **응답 중단**(네모) 버튼이 보인다. **응답 중단**은 같은 세션의 Claude에 Escape를 보내며 작성 중인 메시지를 보존한다. 도구 결과가 기록되면 완료 여부, 알려진 입력 필드 이름, 결과 JSON 크기를 펼쳐 볼 수 있다.

`AskUserQuestion`은 채팅에 선택형 질문을 표시한다. 답변은 원래 질문과 함께 해당 `PreToolUse` 훅에 돌려준다. 60초 안에 보낸 답이 없거나 사용자가 터미널 인계를 선택하면 Claude의 기본 질문을 사용한다. 로그인·폴더 신뢰·MCP 초기 승인은 대화 화면의 카드로 처리한다(D24). Claude의 원래 화면은 머리말의 **터미널** 보기 버튼(터미널 아이콘)으로 언제든 볼 수 있다.

대화 보기의 Bash, Edit, Write, MultiEdit 권한 요청은 방패 아이콘과 제목 줄, 테두리 상자 안의 명령 또는 파일 입력 전문, 거절 사유 입력란, 버튼 줄을 차례로 보인다. 버튼 줄은 채운 **이번만 허용**을 맨 앞에 두고, 나머지(**세션 동안 허용**, **거절**, **터미널에서 확인**)는 테두리만 있는 버튼으로 둔다. 계획 승인 카드도 같은 모양이며 채운 **계획 승인**을 맨 앞에 둔다. 거절 사유 입력란은 선택 사항이며, 사유는 Claude에게 거절 메시지로 전달된다. 사유가 500바이트를 넘으면 보내지 않고 이유를 표시한다. **세션 동안 허용**은 이번 Claude 실행 동안 같은 요청을 다시 묻지 않게 하는 허용 규칙을 Claude 메모리에만 추가한다(`destination: session`). 설정 파일에는 쓰지 않는다. Bash는 명령 전문과 똑같은 명령 하나만 허용한다(**이 명령은 세션 동안 허용**). 명령에 `*`, `&`, `|`, `;`, `` ` ``, `(`, `)`, 줄바꿈이 있으면 규칙이 와일드카드로 넓어지거나 하위 명령으로 나뉘어 맞지 않으므로 이 버튼을 표시하지 않는다. Edit·Write·MultiEdit는 파일 편집 도구 전체를 허용한다(**파일 편집은 세션 동안 허용**, 규칙 `Edit`). 계획 모드의 `ExitPlanMode` 요청은 계획 승인 카드로 표시한다. 카드는 계획 본문을 Markdown으로 보이고 **계획 승인**과 **계속 계획**을 둔다. **계획 승인**은 원래 입력을 그대로 돌려주어 허용하고, **계속 계획**은 거절 사유와 함께 거절한다. 계획이 비었거나 64KiB를 넘거나 제어 문자가 있으면 Claude의 기본 확인 화면에 맡긴다. 결정이 전달되면 대화에서 그 시점의 메시지 뒤에 결정 기록(**허용함**, **세션 동안 허용함**, **거절함**과 사유, **계획 승인함**, **계속 계획함**)을 남긴다. 결정 기록은 앱 화면에만 있고 화면을 다시 불러오면 사라진다. 입력이 8KiB나 64줄을 넘으면 대화 보기에 표시하지 않고 Claude의 기본 확인 화면에 맡긴다. 표시하는 입력은 잘리거나 스크롤 상자에 숨지 않는다. 결정은 원래 권한 훅에 한 번만 반환한다. 앱의 60초 대기가 끝나거나 사용자가 **터미널에서 확인**을 선택하면 Claude의 기본 확인 화면에서 이어서 처리한다. 대기 중인 캔버스 폼은 이름과 이동 버튼을 표시한다. 확인 대기 중에는 작성한 메시지를 보존한다.

**transcript 경로 받기**

- Hook 요청의 `transcript_path`(§4.4)를 아래 조건을 모두 만족할 때만 받는다. 하나라도 어기면 버리고 경고 로그를 남긴다. 로그에 경로 값은 남기지 않는다.
  - 절대 경로이고 `filepath.Clean`한 값과 같다.
  - 확장자가 `.jsonl`이다.
  - 심볼릭 링크를 푼 실제 경로가 `<Claude 설정 폴더>/projects/` 아래다. Claude 설정 폴더는 앱 환경에 `CLAUDE_CONFIG_DIR`가 있으면 그 값, 없으면 `~/.claude`다.
  - 파일이 아직 없을 수 있다. 있으면 일반 파일이어야 한다.
- 받은 경로의 심볼릭 링크를 푼 실제 경로가 지금 읽는 경로와 다르면 새 경로로 바꾸고 처음부터 다시 읽는다(`replace: true`). 비교와 이후 읽기는 모두 실제 경로로 한다. 글자는 달라도 같은 파일을 가리키면 바꾸지 않는다.

**transcript 읽기**

- 처음에는 파일 끝 2MiB만 읽는다. 잘린 첫 줄은 버린다.
- 그 뒤에는 파일 변경 알림이 도착하면 즉시 확인하고, 알림이 누락돼도 250ms마다 파일 크기를 확인한다. 늘어난 부분만 읽으며 파일이 줄어들거나 바뀌면 다시 읽는다(`replace: true`).
- 새 경로의 파일이 아직 없으면 빈 메시지 배열로 바꾸고(`replace: true`) 파일이 생기기를 기다린다.
- 줄 끝(`\n`)이 없는 마지막 줄은 다음 확인 때 다시 읽는다. 1MiB를 넘는 한 줄과 JSON이 아닌 줄은 건너뛴다.
- 읽기 오류는 대화 화면에만 영향을 준다. 세션, 터미널, 캔버스, MCP 도구는 계속 동작한다.

**메시지로 바꾸기**

transcript 한 줄(JSON 객체)에서 아래 필드만 읽는다. 최상위 `type`이 `user`나 `assistant`인 줄만 쓴다. `api-request-blob`처럼 `message`가 있어도 `type`이 다른 줄, 모르는 `type`, 나머지 필드는 무시한다. 예외로 `type`이 `ai-title`인 줄은 `aiTitle`만 읽어 탭 제목(§4.7)에 쓰고 대화 메시지로 보내지 않는다. `isMeta`가 참인 줄과, 글이 `<local-command-`로 시작하는 사용자 줄(로컬 명령 출력)도 건너뛴다. content가 문자열이고 글이 `<command-`로 시작하는 사용자 줄(슬래시 명령 기록)은 `<command-name>`의 명령 이름과 `<command-args>`의 인자를 공백 하나로 이어 사용자 질문 말풍선으로 보인다(예: `/context`, `/self-review 다시 돌려줘`). 인자가 비면 이름만 보인다. `<command-name>`이 없거나 `/`로 시작하지 않으면 건너뛴다. content가 블록 배열인 사용자 줄에서 `<command-`나 `<local-command-`로 시작하는 text 블록은 건너뛴다.

| transcript | 메시지 |
| --- | --- |
| `type: "user"`, `message.content`가 문자열이거나 `text` 블록 | `role: "user"`, `kind: "text"` |
| `type: "assistant"`, `text` 블록 | `role: "assistant"`, `kind: "text"` |
| `type: "assistant"`, 내용이 비어 있지 않은 `thinking` 블록 | `role: "assistant"`, `kind: "thinking"`, `text`는 생각 내용. 16 KiB를 넘으면 글자 경계에서 자르고 `…`를 붙인다. 내용이 빈 블록과 `redacted_thinking`은 버린다 |
| `type: "assistant"`, `tool_use` 블록 | `role: "assistant"`, `kind: "tool"`, `tool_name`은 블록의 `name` |
| `type: "user"`, `tool_result` 블록 | 새 메시지를 만들지 않는다. `is_error`가 참이면 `tool_use_id`가 같은 도구 메시지의 `is_error`를 참으로 바꾼다 |
| `TodoWrite`·`TaskCreate`·`TaskUpdate` 도구 기록 | 도구 메시지와 별도로 `id: "tasks"`, `role: "system"`, `kind: "tasks"` 메시지를 같은 `id`로 갱신한다. `tasks`는 `{"id", "text", "status"}` 목록이다 |

- 작업 목록: Claude가 관리하는 할 일을 대화 입력창 위 **작업 목록**에 보인다.
  - `TodoWrite`는 입력의 `todos`(배열 또는 배열을 담은 JSON 문자열) 전체로 목록을 바꾼다. 항목의 `content`가 `text`, 순서가 `id`가 된다.
  - `TaskCreate`는 결과가 성공이고 구조화된 결과에 `task.id`가 있을 때 입력의 `subject`로 `pending` 항목을 끝에 붙인다.
  - `TaskUpdate`는 결과가 성공일 때 입력의 `taskId` 항목에 `status`와 `subject`를 반영한다. `status: "deleted"`는 항목을 지우고, 아래 세 값이 아닌 `status`는 무시한다.
  - `status`는 `pending`, `in_progress`, `completed`만 쓴다. `TodoWrite`에서 다른 값의 항목은 버린다. 항목은 100개, `text`는 500 바이트, `id`는 64 바이트까지다. 결과를 기다리는 `TaskCreate`·`TaskUpdate` 호출은 100개까지만 기억한다. 입력을 해석하지 못한 호출은 목록을 바꾸지 않는다.
  - 목록은 읽기 시작한 transcript에서 다시 만든다. 앞부분을 건너뛴 긴 transcript에서는 보지 못한 항목이 빠질 수 있다.
  - 화면은 완료 수와 전체 수를 제목에 보이고, 항목마다 상태 표시와 글을 보인다. 끝나지 않은 항목이 있으면 펼쳐 두고, 모두 끝나면 접는다. 목록이 비면 숨긴다.
- 도구 상세: 끝난 도구 메시지는 transcript에 있는 범위에서 아래를 더 담는다. 값을 읽지 못하면 그 필드를 비운다.
  - `detail`: 무엇에 실행했는지 한 줄. 실행 중인 도구 메시지도 담는다. 입력의 `command`, `file_path`, `notebook_path`, `path`, `pattern`, `query`, `url` 중 처음 있는 문자열이다. 500 바이트까지다.
  - `output`: 결과 본문. `tool_result`의 문자열이나 `text` 블록을 이은 글이다. `Read`, `Edit`, `Write`, `MultiEdit`, `NotebookEdit`, 서브에이전트(`Agent`, `Task`), `TodoWrite`·`TaskCreate`·`TaskUpdate`는 담지 않는다. 앞에서부터 4 KiB까지다.
  - `exit_code`: `Bash`만. 실패한 결과 본문이 `Exit code N`으로 시작하면 N, 성공이면 0이다. 중단된 결과(`toolUseResult.interrupted`)는 비운다. `Exit code N` 줄은 `output`에서 뺀다.
  - `duration_ms`: `tool_use` 줄과 `tool_result` 줄의 `timestamp` 차이. 둘 중 하나를 읽지 못하거나 음수면 비운다.
  - `links`: `WebSearch`만. `toolUseResult.results[].content[]`의 `{title, url}` 중 `http`·`https` 주소만 20개까지. `title`은 200 바이트까지다.
  - `change`: 성공한 `Edit`·`MultiEdit`·`Write`. `{"file", "added", "removed"}`. `file`은 `toolUseResult.filePath`의 파일 이름, 줄 수는 `structuredPatch`의 `+`·`-` 줄 수다. 새로 만든 `Write`(`type: "create"`)는 `content` 줄 수가 `added`다.
  - 화면은 도구 줄을 한 줄로 보인다. 왼쪽부터 도구 종류 아이콘(명령 · 파일 읽기/쓰기 · 파일 수정 · 검색 · 웹 · 하위 에이전트 · 메타몽 화면 · 다른 MCP · 그 밖), 굵은 도구 이름, `detail`, 오른쪽 끝에 걸린 시간과 `Bash`의 종료 코드, 펼침 화살표를 둔다. 응답 중에 실행 중인 도구는 아이콘 자리에 회전 표시를 보인다. 마우스를 올리면 줄 배경이 바뀌고, 펼치면 화살표가 아래로 돌고 테두리 상자 안에 `output`을 고정폭 글로, `links`를 링크로 보인다. 연속으로 끝난 도구를 묶은 **도구 활동 N건** 줄도 같은 펼침 화살표를 둔다. 링크는 누르면 기본 브라우저로 연다. 메타몽 MCP가 아닌 MCP 도구는 `서버 · 도구`로 표시한다.
  - 한 턴의 `change`는 파일 이름별로 모아(다른 폴더의 같은 이름 파일은 하나로 센다) 턴 끝에 **파일 변경 N · +추가 −삭제**로 보이고, 파일마다 줄 수와 미리보기(있으면)를 보인다.
  - 끝난 턴에 도구나 생각 메시지가 있었고 턴의 마지막 메시지가 Claude의 글이면, 질문과 그 글 사이의 메시지(도구, 생각, 중간 글)를 **N 작업 완료** 줄 하나로 접는다. 줄은 펼침 화살표를 두고, 누르면 접힌 메시지를 그 아래에 펼친다. 줄(펼치면 펼친 메시지) 아래에 가로선을 두어 작업과 최종 답을 나눈다. 처음에는 접혀 있다. N은 질문과 그 글의 `at`(transcript 줄의 `timestamp`) 차이이고, 둘 중 하나가 없거나 차이가 음수면 **작업 완료**만 보인다. 응답 중인 마지막 턴은 접지 않는다. 접힌 메시지는 대화 검색에 걸리지 않는다(닫힌 도구 활동 묶음과 같다).
  - 이전 대화를 읽느라 대화가 맨 아래에 있지 않을 때 새 메시지가 도착하면, 그때 도착한 첫 메시지(대화에 그리는 메시지만 센다. 작업 목록 갱신은 세지 않는다) 위에 강조색 **새 메시지** 줄과 가로선을 둔다. 맨 아래로 돌아와도 줄은 남고, 다시 위로 올라간 뒤 메시지가 도착하면 그 첫 메시지로 옮긴다. 내가 메시지를 보내거나 대화를 통째로 다시 받으면 줄을 지운다. 첫 메시지가 접힌 작업 안에 있으면 줄은 "작업 완료" 줄 위에 둔다.
- 메시지 모양: `{"id", "role", "kind", "text", "tool_name", "is_error"}`. `id`는 transcript 줄의 `uuid`와 블록 순서로 만든다. 작업 목록 메시지만 `kind: "tasks"`, `role: "system"`, 고정 `id: "tasks"`이고 `tasks` 배열(`id`, `text`, `status`)을 담는다.
- `uuid`가 없는 줄은 건너뛴다. `ai-title` 줄은 `uuid`가 없어도 제목으로 읽는다.
- `replace`가 거짓인 묶음에서 이미 받은 `id`의 메시지는 그 자리에서 바꾸고, 새 `id`는 끝에 붙인다. `is_error`가 바뀐 도구 메시지는 같은 `id`로 다시 보낸다.
- 앱은 탭마다 보낸 묶음을 위 규칙대로 쌓아 둔다. 대화 화면은 붙을 때(WebView 새로 고침 포함) `chat:messages`를 먼저 구독하고 `SessionService.Messages`로 지금 메시지를 받는다. 받는 동안 온 묶음이 더 새롭다. `replace`가 참인 묶음이 왔으면 받은 목록을 버린다. 아니면 받은 목록 순서를 따르되 같은 `id`는 묶음의 메시지를 쓰고, 묶음에만 있는 메시지는 끝에 붙인다.
- 성공 결과가 연결된 `Edit`는 파일 이름과 변경 전후 텍스트의 제한된 미리보기를 제공한다. `Write`는 Claude의 구조화된 결과에서 새 파일 또는 원본이 기록된 덮어쓰기를 확인할 수 있을 때 표시한다. 두 텍스트 합계가 8 KiB를 넘거나 숨김·민감 파일 이름 또는 키 파일 확장자에 해당하면 미리보기를 생략한다. 그 밖의 도구 입력과 도구 결과 본문은 프론트엔드로 보내지 않는다. `thinking` 메시지는 대화에서 접힌 **생각** 항목으로 보이고, 펼치면 내용을 표시한다.
- 프론트엔드는 `text`를 글자로만 그린다. HTML로 해석하지 않는다(§6).

**입력 보내기**

- `SessionService.Send`는 탭과 줄바꿈을 제외한 제어 문자를 제거한다. 줄바꿈을 `\r`로 바꾼 뒤 `\x1b[200~` … `\x1b[201~`로 감싸 PTY에 쓴다. 이어서 `\r`을 따로 써서 제출한다.
- 빈 글(공백만 있는 글 포함)은 보내지 않는다.
- 상태가 `blocked`일 때 대화 보기면 대화 화면에서 권한 요청(Bash, `Edit`·`Write`·`MultiEdit`)에 허용·거절하고 질문에 답할 수 있다. 메타몽은 사용자의 선택을 원래 훅의 응답으로 전할 뿐 스스로 결정하지 않는다(§4.4). 터미널 보기이거나 대화에서 처리하지 않는 요청이면 "터미널에서 확인이 필요합니다" 안내와 터미널 전환 버튼을 보여 준다.
- 새 세션과 다시 연 세션은 터미널 화면으로 시작한다. 신뢰 폴더 창과 `.mcp.json` 승인 창은 시작을 막고, 신뢰 폴더 창의 기본 선택은 "No, exit"라서 입력창의 Enter가 세션을 끝낼 수 있다. 사용자가 대화 화면으로 바꾼다.
- transcript 줄은 응답 중에 계속 붙고, `Stop` hook 뒤에도 몇 줄 더 붙는다. 그래서 `Stop`에서 읽기를 멈추지 않는다.

### 4.7 여러 세션

- 세션마다 §4.2–4.6을 따로 실행한다. 토큰, 포트, 임시 파일, SurfaceStore, transcript 읽기를 나누지 않는다.
- 실행 중인 세션이 8개면 `New`와 `Reopen`은 오류를 돌려준다. 시작하는 중에 닫은 세션도 그 시작이 끝날 때까지 센다.
- 탭 제목은 Claude Code가 기록에 쓴 AI 제목(`ai-title` 줄)의 앞 40자다. AI 제목이 여러 번 오면 마지막 것을 쓴다. AI 제목이 아직 없으면 첫 사용자 메시지의 앞 40자다. `/`로 시작하는 메시지(슬래시 명령)는 제목으로 쓰지 않고 다음 사용자 메시지를 본다. AI 제목은 대화에 메시지로 보이지 않는다. 메시지가 없으면 Go는 빈 제목을 보내고, 화면에는 화면 언어(§4.14)의 "새 세션"을 보인다. 예전 버전이 메시지 없는 세션의 제목으로 저장한 "새 세션"은 복원할 때 빈 제목으로 읽는다. 그 세션은 첫 사용자 메시지로 다시 제목을 얻는다.
- 세션 목록은 창 왼쪽 사이드바에 만든 순서로 둔다. 각 줄에는 상태 점, 제목, 상태 글자를 보이고, 닫기 버튼(`Close`)을 둔다. `exited` 세션의 줄과 그 세션의 agent 패널 머리에는 "다시 열기" 버튼(`Reopen`)을 보인다. 사이드바는 Cmd+B로, agent 패널은 Cmd+L로 접고 펼친다.
- 알림: 세션이 실행 중에 `exited`가 되면, 그리고 새 세션이나 다시 연 세션의 `warnings`가 비어 있지 않으면 알림을 하나 만든다. 앱 시작 때 되살린 세션과 `Close`로 닫은 세션은 알리지 않는다. 다시 열기가 시작에 실패하면 알림을 만들지 않는다. 그 실패는 오류 창으로 알린다. 알림은 창 오른쪽 위에 잠깐 떴다가 사라지고, 제목 줄의 알림 버튼(벨) 목록에 남는다. 벨에는 확인하지 않은 알림 수를 보인다. 목록의 알림은 "확인"을 누르면 지워진다. 확인하지 않은 알림은 그 viewer의 앱 저장소에 남아 다음 실행 때도 보인다. 알림의 "세션으로 이동"은 그 세션을 활성 세션으로 만든다.
- 데스크톱 알림: 앱 창에 포커스가 없을 때 세션 상태가 아래처럼 바뀌면 macOS 알림을 하나 보낸다. 제목은 세션 제목을 한 줄로 바꾸고 제어 · 서식 문자를 뺀 글(남는 글이 없으면 "새 세션"), 본문은 화면 언어(§4.14)의 안내 글이다. `working`이 `done`이 되면 "Claude가 응답을 마쳤습니다", 실행 중인 세션이 `blocked`가 되면 "Claude가 답을 기다립니다", 실행 중에 `exited`가 되면 "세션이 종료되었습니다"다. 처음 보는 세션, 앱 시작 때 되살린 세션, `Close`로 닫은 세션, 위 앱 안 알림을 만들지 않는 경우(다시 열기 실패 등), 첫 세션 목록을 읽는 동안이나 다시 열기를 기다리는 동안 받아 나중에 앱 안 알림으로만 알리는 변경은 보내지 않는다. 처음 보낼 때 macOS가 알림 허용을 묻는다. 허용하지 않았거나 앱 번들 밖에서 실행해(개발 모드) 알림을 쓸 수 없으면 보내지 않고 오류도 보이지 않는다. 알림을 누르면 macOS가 앱을 앞으로 가져온다. 세션 이동은 하지 않는다. 바인딩 `NotificationService.Notify(title, body)`는 UTF-8이고 제어 · 서식 문자가 없는 제목(1–200바이트)과 본문(1–500바이트)만 받고, 아니면 `invalid_text`, 알림을 쓸 수 없으면 `notifications_unavailable`로 실패한다.
- 새로 연 세션이 활성 세션이 된다. 활성 세션을 닫으면 목록의 다음 세션, 없으면 이전 세션이 활성 세션이 된다.
- 캔버스는 창의 주 영역이고, 대화 화면 · 터미널은 오른쪽 agent 패널에 둔다. 사용자는 패널 너비를 끌어서 바꾸고, 패널을 접어 캔버스를 넓게 볼 수 있다. 접어도 세션은 계속 동작한다.
- 탭마다 대화 화면, 터미널, 캔버스를 따로 둔다. 활성 탭이 아닌 세션의 터미널 출력과 대화 메시지도 받아 둔다. 활성 세션을 바꿨을 때 빠진 내용이 없어야 한다.
- 개발 중 WebView가 다시 로드되면 실행 중인 세션의 최근 PTY 출력(최대 1 MiB)을 메모리에서 읽어 터미널을 복원한다. 복원 중 받은 출력은 이어서 처리하며 이전 출력에 터미널 응답을 다시 보내지 않는다. 이전 출력을 읽지 못하면 터미널 위에 "이전 터미널 출력을 불러오지 못했습니다. 새 출력부터 표시합니다."를 보이고 새 출력부터 표시한다.
- `Reopen`은 `exited` 세션에만 쓸 수 있다. 앱 재시작으로 되살린 세션(§4.8)도 `exited`다. 같은 탭과 `session_id`, 캔버스를 유지하고 `~/.metamong`에서 agent를 새로 띄운다. 새 토큰과 새 MCP 서버를 쓴다. 마지막으로 받은 transcript 파일 이름(확장자 뺀 부분)이 UUID 꼴이면 `--resume <그 값>`을 §4.2 명령에 붙인다. 아니면 새 대화로 시작한다.
- 앱을 끝내면 모든 세션을 §4.3대로 끝낸다. 세션 목록과 캔버스는 §4.8대로 저장해 두었다가 다음 실행 때 되살린다. transcript 파일은 Claude Code의 것이라 메타몽이 지우지 않는다.
- 앱을 끝내는 중에 부른 `SessionService` 메서드가 그 때문에 실패하면, 거부된 Promise의 `cause`가 `{"code": "closed"}`다. 프론트엔드는 이 오류에 오류 창을 띄우지 않는다. 앱이 곧 닫히기 때문이다.

### 4.8 세션 저장

- 세션마다 파일 하나를 `<사용자 설정 폴더>/metamong/sessions/<session_id>.json`에 둔다. 사용자 설정 폴더는 Go `os.UserConfigDir()`의 값이다(macOS는 `~/Library/Application Support`). Agent 작업 폴더(`~/.metamong`) 밖에 두어 agent가 저장 파일을 바꾸지 못하게 한다.
- 폴더는 권한 `0700`으로 만들고, 파일은 `0600`으로 쓴다. 폴더가 심볼릭 링크이거나, 디렉터리가 아니거나, 소유자가 현재 사용자가 아니거나, group · other 쓰기 권한이 있으면 저장하지도 불러오지도 않고 경고 로그를 남긴다. 앱과 세션은 계속 동작한다.
- 파일에는 `session_id`, 제목, 만든 시각, 마지막으로 받은 transcript 경로(§4.6), SurfaceStore의 surface 전부(생성 순서, `revision`, `input` 포함)를 넣는다. 세션 설정 중 모델, 생각 수준(effort), 빠른 모드도 넣어 `Reopen` 때 그대로 쓴다. 앱을 끝낼 때 Claude가 응답 중이었는지(`interrupted`)도 넣는다. 권한 모드는 일부러 넣지 않는다. 다시 연 세션은 기본(가장 안전한) 권한 모드로 시작한다. 토큰, 포트, 터미널 출력, 대화 메시지는 넣지 않는다. 대화는 transcript에서 다시 읽는다.
- 세션을 만들 때, surface가 바뀔 때(`render_ui`, `request_input`, 입력 끝남), 제목이 바뀔 때, 새 transcript 경로를 받을 때 쓴다. 같은 폴더의 임시 파일에 쓰고 이름을 바꿔 통째로 바꾼다. 쓰기에 실패하면 경고 로그만 남기고 세션은 계속한다.
- 앱을 끝낼 때, 실행 중이고 상태가 `working`이나 `blocked`이며 transcript 경로가 있는 세션은 `interrupted`를 참으로 쓴 뒤 세션을 멈춘다. 그 밖의 세션은 이 시점에 다시 쓰지 않는다.
- `Close`로 닫은 세션과 시작에 실패해 사라진 세션의 파일은 지운다. 지우기에 실패하면 경고 로그만 남긴다. 남은 파일은 다음 실행 때 세션으로 되살아난다. 앱을 끝낼 때는 지우지 않는다.
- 앱을 시작하면 모든 파일을 읽어 만든 시각 순서로 세션을 되살린다. 되살린 세션은 아래와 같다.
  - 상태는 `exited`이고 agent를 띄우지 않는다. 사용자가 "다시 열기"(`Reopen`)를 누르면 §4.7대로 `--resume`으로 이어간다.
  - 실행 중이 아니므로 §4.7의 8개 제한에 세지 않는다. `warnings`는 빈 배열이다.
  - 제목은 저장한 값의 앞 40자다. UTF-8이 아니거나 비었으면 빈 제목이다(§4.7).
  - `interrupted`는 저장한 값이 참이고 transcript 경로가 남았을 때만 참이다. `Reopen`이 성공하면 거짓으로 바꾸고 다시 저장한다. `SessionInfo`의 `interrupted`로 화면에 알린다(§4.6).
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
- 위 규칙은 모두 한 페이지(§4.10) 안에서 적용한다. 배치 · 밀어내기 · 위로 당기기 · 저장은 페이지마다 따로 한다. 세부 패널 surface(§4.11)는 그리드에 없으므로 배치가 없다.

### 4.10 캔버스 페이지

- 세션 캔버스의 카드는 저장값의 `page`(§5.1)가 정한 페이지 하나에만 보인다. 카드가 없으면 페이지도 없다.
- `page`가 없는 카드는 기본 페이지에 간다. 기본 페이지는 이름이 없고 탭에는 "기본"으로 보인다.
- 페이지는 그 페이지에 카드가 하나 이상 있을 때만 있다. Agent가 처음 쓴 `page` 이름이 새 페이지가 된다. 카드가 모두 다른 페이지로 옮겨 가면 그 페이지는 없어진다.
- 기본 페이지가 있으면 맨 앞에 둔다. 나머지 탭은 페이지 이름의 유니코드 코드 포인트 순서로 정렬한다.
- 캔버스에 페이지가 하나 이상 있으면 탭 줄을 보인다.
- 사용자는 탭을 눌러 보이는 페이지를 바꾼다. 선택한 탭의 **×**를 누르고 삭제를 확인하면 해당 페이지와 카드들을 지운다. 기본 페이지와 마지막 페이지도 삭제할 수 있다. 대기 중인 폼이 있는 페이지는 폼을 먼저 제출하거나 취소해야 한다. 페이지를 만들거나 이름을 바꾸거나 카드를 다른 페이지로 옮기는 동작은 Agent가 맡는다.
- 삭제 대상이 확인하는 사이에 바뀌면 삭제를 거부한다. 삭제된 카드의 저장 배치도 지운다. 같은 이름과 ID로 나중에 다시 그리면 새 카드와 페이지가 생긴다.
- 사용자는 카드 머리의 **⋯** 메뉴에서 **카드 삭제**를 선택하고 확인해 그 카드와 저장 배치를 지울 수 있다. 대기 중인 폼은 제출하거나 취소한 뒤 지울 수 있다. 같은 페이지의 다른 카드는 유지된다.
- 캔버스를 처음 열면 첫 탭을 보인다. 보던 페이지는 저장하지 않는다.
- 보이지 않는 페이지에 카드가 추가되거나 갱신되면 화면은 그대로 두고 그 탭에 점 표시를 붙인다. 사용자가 그 탭을 열면 점을 지운다.
- 캔버스 상단에 `waiting` 폼의 건수와 폼별 이동 버튼을 표시한다. 다른 페이지의 폼으로 이동하면 해당 페이지를 선택하고, 현재 페이지의 폼이면 폼까지 스크롤한다. 제출, 취소 또는 시간 초과로 끝난 폼은 목록에서 뺀다.
- 보던 페이지가 없어지면 첫 탭으로 간다.
- 같은 `surface_id`를 다른 `page`로 다시 그리면 카드는 새 페이지로 옮겨 간다. 이전 페이지에서 그 카드의 저장 배치는 버린다.

### 4.11 세부 패널

- 저장값의 `display`가 `"panel"`인 surface는 그리드에 보이지 않는다. 어느 페이지에도 속하지 않는다.
- A2UI 버튼의 `event` action 이름이 `open`이면 캔버스는 `action.context.surface_id`의 surface를 캔버스 오른쪽 패널에 연다. 이 동작은 캔버스 안에서 끝난다. 백엔드로 이벤트를 보내지 않고 Agent에 메시지를 보내지 않는다.
- `open`은 그리드의 카드, 패널 안의 surface, 대기 중이거나 끝난 폼(§5.2)에서 쓸 수 있다. 폼에서 `open`을 눌러도 입력값이나 제출 상태는 바뀌지 않는다.
- `open`은 `display`가 `"card"`인 surface도 연다. 이때 그 카드는 그리드에도 그대로 있다.
- 패널은 한 번에 하나다. 패널이 열려 있을 때 다른 `open`이 오면 새 surface로 바꾼다. 뒤로 가기 기록은 두지 않는다.
- 패널 머리에 surface의 `title`과 닫기 버튼(`aria-label="패널 닫기"`)을 둔다. 닫기 버튼, Esc, 패널 밖 어두운 영역 클릭으로 닫는다.
- 전용 패널(`display: "panel"`)이 있을 때 캔버스 상단에 **⋯** 메뉴를 표시한다. **패널 관리**를 펼치면 전용 패널을 열 수 있다. 패널 머리의 **패널 삭제**를 확인하면 열린 패널을 닫고 그 surface를 저장소에서 지운다. 카드로도 보이는 surface는 패널에서 닫기만 할 수 있다. 패널을 삭제해도 열기 버튼은 유지되며, 버튼을 다시 누르면 미리 그린 화면이 없다는 안내를 표시한다.
- 패널 너비는 캔버스 너비의 절반이고, 최소 320px, 최대 캔버스 너비다. 내용이 패널보다 크면 패널 안에서 스크롤한다.
- `context.surface_id`가 없거나 문자열이 아니면 패널을 열지 않고 그 카드에 오류를 보인다.
- 아직 그려지지 않은 `surface_id`를 열면 패널에 "아직 그려지지 않은 화면이다"를 보인다. 패널이 열려 있는 동안 그 surface가 그려지면 패널 내용을 바꾼다.
- 열린 surface가 다시 그려지면 패널 내용도 새 revision으로 바꾼다. 패널을 닫았거나 다른 surface로 바꾼 뒤 그려진 surface는 패널을 열지 않는다.
- 패널 surface는 SurfaceStore에 다른 surface와 똑같이 저장되고, 세션을 다시 열어도 남는다(§4.8).

### 4.12 캔버스 동작 메시지 (2단계)

1단계에서는 패널 열기와 폼 제출을 지원한다. 2단계에서는 API 조회와 Agent 요청 초안을 지원한다.

Agent가 캔버스 화면을 그리고, 버튼마다 동작의 처리 대상을 정한다. 한 화면에서 로컬 동작, Agent 동작, API 동작을 함께 쓸 수 있도록 설계한다.

| 동작 | 언제 | 어디로 | 기다림 |
| --- | --- | --- | --- |
| 패널 열기 | `event` action 이름이 `open`(§4.11) | 캔버스 안 | 없음 |
| 폼 제출 | 대기 중 폼(`input`이 `waiting`)에서 별도 예약 이름을 쓰지 않는 `event` action(§5.2) | `form:submit`(§4.5), 대기 중 `request_input`의 결과 | Agent가 도구 결과를 기다리고 있다 |
| Agent 요청 초안 | `metamong_agent` 또는 일반 surface에서 예약 이름을 쓰지 않는 `event` action | 카드에 복사 가능한 초안 표시. 사용자가 터미널에서 전송 | 없음 |
| API 동작 | 버튼의 `event` action이 `metamong_api`(§4.13) | 메타몽 백엔드가 등록된 API를 호출하고 결과를 같은 surface에 반영 | API 응답 |

처리 순서는 `open`, `metamong_api`, `metamong_agent`, 대기 중 폼 제출, 일반 surface의 Agent 요청 초안이다. 제출된 폼에서는 입력과 제출을 잠근 채 세 예약 동작을 지원한다. 취소·시간 초과된 폼에서는 `open`만 지원한다. 예약된 동작의 입력이 잘못됐거나 해당 기능이 비활성 상태이면 카드에 안내하고 다른 경로로 넘기지 않는다.

동작 메시지 규칙:

- 메시지는 한 줄이다. `[canvas] ` 뒤에 JSON 객체 `{"surface_id", "action", "context"}`를 붙인다. `metamong_agent`는 `context: {"action":"next_page","arguments":{"page":2}}`를 주고, 그 외 동작은 이벤트 이름과 바인딩이 풀린 컨텍스트를 사용한다. 예: `[canvas] {"surface_id":"orders","action":"next_page","context":{"page":2}}`
- 세션 상태가 `idle` 또는 `done`일 때 64 KiB 이하의 요청 초안을 표시한다. 사용자가 복사한 요청은 대화형 터미널의 일반 입력창에 직접 붙여 넣고 전송한다. 캔버스 클릭이나 복사는 PTY에 쓰지 않는다.
- 요청이 차단되면 `working`에서 "Agent가 작업 중입니다"를, `blocked`에서 "Agent가 확인을 기다리는 중입니다"를 카드에 표시한다. `idle` 또는 `done`으로 돌아오면 안내를 지운다. 진행 중인 초안은 카드가 갱신되거나 Agent가 작업·확인 상태에 들어가면 지운다. 클릭을 저장하거나 작업이 끝난 뒤 자동 전송하지 않는다. 로컬 패널 열기, API 조회, 대기 중인 폼 제출은 이 차단과 별개다.
- `done`만으로 일반 입력창이 준비됐다고 판단하지 않는다. 자동 전송과 대기열은 안전한 전송 경로가 실제 대화형 세션에서 검증된 뒤 필요에 따라 검토한다.
- 개발·검증 모드에서 터미널 크기가 바뀌면 이전 입력창 판별을 폐기한다. 새 터미널 출력에서 빈 입력창을 확인해야 자동 제출할 수 있다. 붙여넣기 뒤 앱이 확인 요청을 감지했다면 Enter 전송을 중단한다.
- 캔버스 요청은 일치하는 Claude 수신 훅을 받은 뒤 카드에 수신을 표시한다. 훅을 받지 못하면 수신 여부를 확인할 수 없었다고 안내한다.

`open`은 §4.11의 로컬 동작이다. `load: true`로 세부 내용을 요청하는 기능은 2단계 후속으로 검토한다. 도입할 때는 동작을 발생시킨 surface의 ID와 불러올 대상 surface의 ID를 메시지 계약에서 구분한다.

### 4.13 캔버스 API 동작 (2단계)

Agent는 A2UI 버튼의 `action.event`에 아래와 같이 등록된 읽기 작업과 인자를 연결한다. `arguments`의 바인딩은 누른 시점에 풀린다. 인자가 없는 작업은 빈 객체를 준다.

```json
{
  "name": "metamong_api",
  "context": {
    "operation": "orders.getDetail",
    "arguments": { "orderId": { "@path": "/orderId" } }
  }
}
```

- 사용자가 운영체제 설정 폴더의 `metamong/canvas-api.json`에 작업을 등록한다. macOS에서는 `~/Library/Application Support/metamong/canvas-api.json`이다. 권한을 `0600`으로 설정하고 앱을 다시 시작한다. 상위 키는 작업 이름이고 해당 값은 고정 `url`, 필수 문자열 쿼리 키 목록 `query`(최대 16개, 키마다 4096 UTF-8 바이트 이하 값), JSON Schema `result`, 선택적 `bearer`를 담는다. Agent는 작업 이름과 인자만 제공한다. 백엔드는 HTTPS 또는 IP가 루프백인 HTTP 목적지에 GET만 보내고 리다이렉트는 거부한다.
- 앱의 **캔버스 API 설정**에서도 새 작업을 등록할 수 있다. 앱에서 등록한 작업은 바로 반영한다. 등록할 때 설정 파일을 다시 읽으므로, 앱 실행 중 파일을 직접 고친 내용도 이때 함께 반영된다. 기존 작업 이름은 덮어쓰지 않는다. **연결 확인**은 등록된 작업의 연결과 응답 스키마 일치 여부를 확인한다. 인증이 필요한 작업은 설정 파일에서 등록한다.
- 앱 셸은 `session_id`, `surface_id`, `revision`, 작업 이름과 풀린 인자를 백엔드에 넘긴다. 백엔드는 실행 중인 세션과 최신 surface revision을 확인하고, 해당 surface에 선언되지 않았거나 사용자에게 허용되지 않은 작업은 거부한다. 이 호출에는 Agent 상태를 사용하지 않는다.
- 동시에 같은 surface에서 API 요청은 하나만 진행한다. 요청 중에는 카드에 진행 상태를 표시하고 같은 surface의 추가 API 호출을 차단한다. 로컬 동작과 대기 중인 폼 제출은 계속 쓸 수 있다. 추가 클릭은 저장하지 않는다.
- 성공 결과는 등록된 결과 스키마에 맞춘 JSON 값이다. 앱은 클릭한 surface의 A2UI 데이터 모델 `/api/results/<operation>`에 값을 반영한다. 작업 이름은 영문자·숫자·밑줄·점만 사용한다. 결과는 해당 revision에서만 유지하고 세션 저장이나 Agent 대화에 넣지 않는다.
- 첫 버전에서 백엔드 호출은 10초를 넘기지 않고 응답 본문은 1 MiB까지만 읽는다. 실패하면 기존 결과를 유지하고 카드에 오류를 표시한다. 네트워크 오류나 시간 초과는 사용자가 버튼을 다시 눌러 재시도할 수 있다. 세션이 끝나거나 카드가 다시 그려지면 진행 중인 요청을 취소하고 늦은 응답을 버린다. 자격 증명과 외부 오류 본문은 캔버스나 로그에 전달하지 않는다.

사용자가 이미 실행 중인 로컬 주문 API를 등록하는 예다. 이 API는 주문번호를 쿼리로 받고 `{"status":"shipped"}`처럼 응답한다.

```json
{
  "orders.getDetail": {
    "url": "http://127.0.0.1:8080/orders/detail",
    "query": ["orderId"],
    "result": {
      "type": "object",
      "properties": { "status": { "type": "string" } },
      "required": ["status"],
      "additionalProperties": false
    }
  }
}
```

### 4.14 화면 언어

- 앱이 만든 문구(버튼, 안내, 빈 상태, 오류 창, 알림)는 한국어와 영어로 보인다. Agent가 보낸 A2UI · Vega-Lite 내용, 대화 메시지, 터미널 출력은 번역하지 않는다.
- 화면 언어는 WebView의 `navigator.languages`를 앞에서부터 보고, 주 언어 태그가 `ko`이면 한국어, `en`이면 영어로 정한다. 둘 다 없으면 영어다. 앱을 실행하는 동안에는 바뀌지 않는다. 시스템 언어를 바꾸면 앱을 다시 시작해야 한다.
- 문서 루트의 `lang` 속성은 정한 화면 언어다. 한국어 번역을 불러오지 못하면 영어로 시작하고 `lang`은 `en`이다.
- Wails 바인딩이 사용자에게 보일 오류를 돌려주면, 거부된 Promise의 `cause`에 `{"code": ...}`를 붙인다. 문구에 값이 들어가는 코드는 같은 객체에 그 값을 함께 넣는다. 프론트엔드는 `code`로 화면 언어의 문구를 고르고 오류 메시지 문자열을 보이지 않는다. 코드를 모르거나 `cause`가 없으면 화면 언어의 일반 실패 문구를 보인다.
- Go의 오류 메시지와 로그는 영어다. Agent가 읽는 MCP 도구 결과와 서버 안내문(§5)도 영어다.

## 5. MCP 도구 계약

### 5.0 서버 안내문 (instructions)

MCP 서버는 연결 응답(`initialize`)의 `instructions`에 안내문을 담는다. Claude Code는 이 안내문을 시스템 프롬프트에 넣는다. 그래서 Agent는 세션을 열자마자 메타몽 안에서 돌고 있다는 것을 안다. 실행 인자(§4.2)는 바꾸지 않는다.

안내문에는 아래를 적는다.

- Agent는 메타몽 데스크톱 앱 안에서 실행 중이고, 사용자는 터미널 옆 캔버스를 본다.
- 캔버스 · 화면 · UI · 차트 · 그래프 · 표 · 대시보드를 보여 달라는 요청은 `render_ui`로 캔버스에 그리라는 뜻이다. 파일(HTML 등)을 만들거나 터미널에 텍스트로 그리지 않는다.
- 차트는 `kind` `"vega-lite"`, 그 밖의 화면은 `kind` `"a2ui"`로 그린다.
- 사용자에게 값이나 선택을 받아야 하면 `request_input`으로 캔버스 폼을 띄운다.
- 캔버스는 12칸 그리드다. 카드 여러 개를 나란히 둘 때는 `render_ui`의 `layout`으로 배치한다.
- 화면이 많으면 `page`로 페이지(탭)를 나눈다. 페이지를 쓰기 시작하면 모든 카드에 페이지 이름을 붙인다. 다시 그릴 때 `page` · `display`를 빼면 이전 값이 남는다.
- 표 행의 세부 내용은 행마다 `display` `"panel"` surface로 그리고, 행의 버튼에 `event` action `open`과 `context` `{"surface_id": ...}`를 단다. 사용자가 누르면 캔버스가 그 surface를 패널로 연다.
- (2단계) Agent 요청 버튼은 `metamong_agent`로 선언할 수 있다. 사용자가 `[canvas] `로 시작하는 초안을 터미널에서 전송하면, 같은 `surface_id`를 다시 그려서 답한다(§4.12).
- (2단계 API) API 버튼은 §4.13의 `metamong_api` 동작으로 선언하고 결과는 `/api/results/<operation>`에 바인딩한다. 활성화된 작업 이름을 사용자나 신뢰할 수 있는 등록 정보에서 확인한 경우에만 버튼을 제공한다.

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
| `page` | string | 아니요 | 카드를 둘 페이지 이름(§4.10). 없으면 이전 값, 처음이면 기본 페이지 |
| `display` | `"card"` \| `"panel"` | 아니요 | `"card"`는 그리드의 카드, `"panel"`은 `open`으로만 여는 세부 패널(§4.11). 없으면 이전 값, 처음이면 `"card"` |

`layout`의 네 값은 모두 정수이고 모두 있어야 한다. `x`는 0–11, `w`는 2–12, `x + w`는 12 이하, `y`는 0–1000, `h`는 2–40이다. 어기면 저장하지 않고 어느 값이 틀렸는지 적은 오류 결과를 돌려준다. 같은 `surface_id`로 `layout` 없이 다시 호출하면 카드는 제자리에 남는다.

`page`는 1–40자이고 앞뒤 공백과 제어 문자가 없어야 한다. `display`는 `"card"`나 `"panel"`이다. `display`가 `"panel"`이면(이전 값을 남긴 경우 포함) `layout`과 `page`를 함께 줄 수 없다. 어기면 저장하지 않고 어느 값이 틀렸는지 적은 오류 결과를 돌려준다.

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

저장값: 세션의 SurfaceStore는 surface마다 `{"id", "kind", "title", "payload", "layout", "page", "display", "revision", "input"}`를 저장한다. `layout`은 `render_ui`가 받은 값이다. 같은 id를 `layout` 없이 다시 그리면 이전 `layout`을 그대로 둔다. 한 번도 받지 않았으면 없다. `surface:changed`와 `canvas.Service.Surfaces`가 이 값을 보낸다.

- `page`는 `layout`처럼 받은 값이다. 같은 id를 `page` 없이 다시 그리면 이전 `page`를 그대로 둔다. 한 번도 받지 않았으면 없다(기본 페이지). 이름 붙은 페이지에 간 카드를 기본 페이지로 되돌리는 방법은 없다.
- `display`도 같은 id를 `display` 없이 다시 그리면 이전 값을 그대로 둔다. 처음 그릴 때 없으면 `"card"`다. `"panel"`로 그리면 이전 `layout`과 `page`를 지운다.
- 이전 값을 남긴 뒤의 `display`가 `"panel"`인데 `layout`이나 `page`를 받으면 오류 결과다. 패널을 카드로 바꾸려면 `display` `"card"`를 함께 준다.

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
| `page` | string | 아니요 | 폼 카드를 둘 페이지 이름(§4.10, §5.1과 같은 규칙). 없으면 이전 값, 처음이면 기본 페이지 |
| `timeout_seconds` | integer | 아니요 | 대기 제한 시간. 기본값은 3300초(55분)다. Claude Code 서버별 `timeout`(1시간)보다 짧게 잡아서 메타몽이 먼저 `timeout` 결과를 돌려준다. 1~3300만 받는다. 범위 밖이면 오류 결과 |

결과:

- 제출: `{ "status": "submitted", "values": { ... } }`. 입력 필드가 없어도 `values`는 `{}`로 항상 있다
- 취소: `{ "status": "cancelled" }` (사용자 취소 또는 세션 종료)
- 시간 초과: `{ "status": "timeout" }`

규칙:

- 제출, 취소, 시간 초과 뒤에는 폼을 읽기 전용으로 바꾼다. 같은 폼을 두 번 제출할 수 없다.
- 폼 surface의 `input`은 그릴 때 `waiting`이다. 요청이 끝나면 SurfaceStore가 같은 `revision`의 `input`을 `submitted` · `cancelled` · `timeout`으로 바꾸고 `input:closed`를 보낸다. `revision`은 바꾸지 않는다. 그 사이 같은 `surface_id`가 다시 그려졌으면(`revision`이 다르면) 저장값을 바꾸지 않는다. 그래서 앱 화면을 다시 불러와도 끝난 폼은 읽기 전용이다.
- 프론트엔드는 `input`이 `waiting`인 폼만 입력을 받는다. 카드에 취소 버튼을 두고 누르면 `form:cancel`을 보낸다. 제출용 A2UI 버튼의 `event`를 받으면 `form:submit`을 보낸다. 끝난 폼은 입력과 제출을 잠그고 결과(제출됨 · 취소됨 · 시간 초과)를 보인다. 후속 동작은 §4.12를 따른다.
- 같은 `revision`의 `input:closed`와 `waiting` 저장값이 순서 없이 오면 끝난 상태를 남긴다.
- 같은 `surface_id`로 대기 중인 요청이 있으면 이전 요청은 `cancelled`로 끝낸다. 이전 · 나중은 폼 surface의 revision으로 정한다. 두 요청이 동시에 와도 화면에 남은 폼(revision이 큰 쪽)이 대기한다.
- 폼 제출은 A2UI 버튼의 `event` action으로 받는다. 입력값은 바인딩(`{"@path": ...}`)이 풀린 `action.context`를 `values`로 돌려준다. `functionCall`, `open`, `metamong_api`, `metamong_agent`는 폼 제출을 일으키지 않는다(§4.11–§4.13).
- 폼 surface의 `display`는 항상 `"card"`다. `layout`은 받지 않는다.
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
- 캔버스 렌더링 코드는 Wails의 Go 바인딩을 직접 호출하지 않는다. 폼 제출 · 취소는 정해진 이벤트(§4.5)로 전달한다. 패널 열기(§4.11)는 백엔드로 가지 않고, Agent 요청 초안(§4.12)은 사용자가 직접 전송한다.
- (2단계) Agent 요청 초안은 버튼의 바인딩이 풀린 컨텍스트를 포함한다. 앱은 사용자가 확인할 수 있는 초안을 표시·복사한다. 개발·검증 모드의 자동 전송 실험은 §10을 따른다. 일반 입력창에만 글과 Enter가 전달되고 권한 확인 창에는 둘 다 전달되지 않음을 실제 Claude Code에서 검증할 때까지 배포 빌드에서는 자동 전송을 비활성화한다(§4.12).
- (2단계) 캔버스 API는 앱 셸을 통해 백엔드에 요청한다. 백엔드가 사용자 허용 범위, 현재 surface revision과 인자 스키마를 검증하고 등록된 목적지로만 요청한다(§4.13).
- MCP 서버는 `127.0.0.1`에만 바인딩한다.
- 세션 토큰은 세션마다 새로 만든다. 세션 종료 후에는 무효다.
- 임시 MCP 설정 파일은 권한 `0600`으로 만들고, 세션 종료 때 삭제한다. 이 파일에는 토큰 값 없이 `${METAMONG_MCP_TOKEN}` 참조만 들어간다. 임시 hook 설정 파일도 같다. 이 파일은 `$METAMONG_MCP_TOKEN` 참조만 담는다.
- Hook 경로(`/hooks/<event>`)도 MCP와 같은 토큰 검증을 거친다. 요청 본문은 로그에 남기지 않는다(§4.4).
- transcript 경로는 §4.6의 조건을 통과한 것만 연다. 대화 화면에는 글과 도구 이름, `Edit`·`Write` 변경 미리보기, 권한·질문 요청의 상세(Bash 명령, `Edit`·`Write`·`MultiEdit` 입력, 질문)만 보낸다.
- `SessionService`는 agent를 띄울 수 있다. 경로를 받지 않고 작업 폴더는 `~/.metamong`으로 고정이다. 폴더 검사와 설정 파일 경고는 §4.2를 따른다. 다시 열기는 `exited` 세션 ID만 받는다. 명령줄과 환경변수는 Go만 만든다.
- 토큰 환경변수 이름에 Claude Code가 자격 증명으로 취급하는 이름을 쓰지 않는다. 예: `ANTHROPIC_AUTH_TOKEN`. 이런 이름은 원격 `headers`에서 빈 값으로 처리된다.
- 메타몽 MCP 서버가 사용자의 다른 MCP 서버와 함께 로드되므로, 서버 이름 `metamong`이 기존 설정과 겹치지 않는지 실행 전에 확인한다. 세션을 시작하거나 다시 열 때마다 작업 폴더에서 `claude mcp get metamong`을 실행한다. 이미 있으면 세션 시작이 실패하고, 이름을 바꾸거나 지우라는 오류를 보인다. 확인 자체가 실패하면(시간 초과 · 알 수 없는 출력) 경고 로그만 남기고 시작한다. 로그에는 Claude의 출력을 남기지 않는다. 출력에 사용자의 서버 이름이 들어 있기 때문이다.

## 7. 범위

### 포함

- Claude Code 여러 세션 실행, 세션 탭, 터미널 표시
- transcript 기반 대화 화면과 입력창(§4.6)
- MCP 도구 `render_ui`, `request_input`
- A2UI와 Vega-Lite 렌더링
- `surface_id` 기반 갱신과 누적
- 캔버스 배치, 페이지(탭), 세부 패널(§4.9–§4.11)
- (2단계) 캔버스 동작 메시지(§4.12)
- (2단계) 사용자에게 허용된 읽기 전용 캔버스 API 동작(§4.13)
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

1단계에서는 Agent가 자기 MCP 서버로 조회하고, 결과를 Vega-Lite `data.values`나 A2UI 데이터 모델에 inline으로 넣어 보낸다. 차트는 보낸 시점의 스냅샷이다. 2단계에서는 사용자에게 허용된 읽기 작업을 A2UI 버튼으로 호출할 수 있다(§4.13).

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
15. 같은 `surface_id`를 다른 `page`로 다시 그리면 기존 카드가 대상 페이지로 옮겨 가고, 이전 페이지의 해당 카드 저장 배치는 지워진다(§4.10).
16. 다른 페이지에서 `request_input`이 시작되면 현재 페이지가 유지되고, “폼으로 이동”을 눌러 해당 폼을 열고 제출할 수 있다(§4.10, §5.2).
17. 사용자가 대기 중이거나 끝난 폼의 `open` 버튼을 누르면 미리 그린 surface가 세부 패널에 열린다. 폼 상태가 유지되고 백엔드 이벤트나 Agent 메시지는 발생하지 않는다(§4.11).
18. (2단계 API) Agent가 작업 중이어도 허용된 API 버튼은 조회 결과를 현재 카드에 반영한다. 허용되지 않은 작업은 외부 호출 전에 거부하고, 카드가 갱신된 뒤 도착한 결과는 화면에 반영하지 않는다(§4.13).
19. (2단계 Agent) 작업 중 클릭으로 초안을 만들거나 전송하지 않는다. 유휴 상태에서 초안을 만들어 복사해도 PTY에는 입력이 들어가지 않는다. 사용자가 대화형 Claude Code의 일반 입력창에서 요청을 직접 전송하면 Agent가 처리한다(§4.12, §6).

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
- [x] 도구를 쓰는 응답의 transcript 기록 (2026-11-19, Claude Code 2.1.328). 대화형 Claude가 `Read`를 실행할 때 assistant 줄의 `tool_use`와 user 줄의 `tool_result`가 순서대로 기록됐다. 두 줄의 timestamp 차이는 37ms였고, 같은 턴의 다음 Bash 권한 확인 창이 뜨기 전에 두 줄을 읽을 수 있었다.
- [x] 실제 macOS 검증 앱과 Claude Code 2.1.328에서 일반 입력창의 주문 요청과 Bash 권한 확인 창을 검증했다. 일반 입력창에서는 `[canvas]` 요청을 제출하고 `ORD-0042` 응답을 받았다. 권한 확인 창에서는 훅 정상 도착, 25초 지연, 누락 세 경우 모두 주문 버튼을 눌러도 선택이 유지됐고 새 `[canvas]` 메시지가 생기지 않았다. 지연·누락 실험은 앱이 세션을 `완료`로 표시하는 동안 눌렀다. 지연 실험은 이후 `PermissionRequest` 도착과 `확인 필요` 전환도 확인했다.
- [ ] 배포 빌드 활성화 전, 입력창을 판별한 시점부터 PTY가 글과 Enter를 받는 시점 사이에 Claude 화면이 바뀌는 경우를 검증한다. 개발·검증 모드의 판별은 이미 수신한 터미널 출력을 기준으로 한다(§4.12, §6).
  - Claude Code 2.1.328에서 `Ctrl+X Ctrl+S`(`chat:sendNow`)로 일반 입력창에 붙여넣은 초안을 제출하고 Claude의 응답을 확인했다. Bash 권한 창이 이미 열린 뒤 동일한 붙여넣기와 단축키 바이트를 PTY에 직접 보냈을 때 창이 유지됐고 transcript에 Bash 도구 결과나 캔버스 요청이 기록되지 않았다. 이 단축키는 사용자가 권한 확인 동작에 다시 지정할 수 있고, 작업 중에는 채팅 입력을 즉시 보내는 동작이므로 배포 경로에는 적용하지 않았다. 배포 경로는 사용자 단축키 설정과 무관하게 권한 UI를 조작하지 않아야 한다. [Claude Code 단축키](https://code.claude.com/docs/en/keybindings)
- [x] 기존 PTY 전송 경로 재검증 (2026-11-19, Claude Code 2.1.328). 대화 탭의 `SessionService.Send`로 테스트 주문 메시지를 보내고 같은 세션에서 응답을 받았다. `AskUserQuestion`의 선택 화면에서 세션은 `blocked`로 바뀌었다. 시작 시 작업 폴더 신뢰 확인 화면에서는 `idle`이었고, 응답 완료 후 터미널에서 `/model` 선택 화면을 열어도 `done`으로 남았다. 두 화면 모두 Enter로 선택을 확정하므로 세션 상태만으로 캔버스의 PTY 전송을 허용할 수 없다. 이 화면들에 자동 입력을 보내지 않았다.
- [x] Claude 입력창의 외부 편집기 확인 (2026-11-19, Claude Code 2.1.328). 검증 앱에서만 `EDITOR` · `VISUAL`을 테스트용 편집기로 설정했다. 일반 입력창에서 Ctrl+G를 누르면 Claude가 편집기를 호출했고 편집 결과가 입력창에 초안으로 표시됐다. 작업 폴더 신뢰 확인 화면과 `/model` 선택 화면에서는 Ctrl+G를 눌러도 해당 화면과 선택이 유지됐다. 편집 결과는 초안을 채우며 제출에는 별도 입력이 필요하다. 이 동작으로 일반 입력창에서의 초안 삽입은 확인했지만, 이후 PTY에 Enter를 보내는 시점까지 같은 화면인지 검증할 수 있는 신호는 확인하지 못했다. [키 바인딩](https://code.claude.com/docs/en/keybindings)
- [x] 개발·검증 모드의 PTY 자동 제출. `wails3 task dev`와 `METAMONG_LIVE_CANVAS_SEND=1 wails3 task verify:live`(`livecheck` 태그 빌드)에서는 `idle` 또는 `done`일 때 보이는 터미널의 붙여넣기 모드와 빈 Claude 입력창을 확인하고 같은 세션의 `Send`로 전달한다. PTY 전송에 성공하면 카드에 표시하고, 입력창 확인에 실패하면 복사할 수 있는 초안을 표시한다. 2026-11-19 실검증에서 주문 버튼으로 보낸 `[canvas]` 메시지와 Claude의 응답을 확인했고, `/model` 선택 화면에서는 차단을 확인했다.
- [ ] 2단계 전송 조사(2026-11-19, Claude Code 2.1.328): `--input-format`은 비대화형 전용이므로 D15 조건을 충족하지 않는다. 커스텀 Channels는 공개 문서상 개발용 허용 및 대화형 확인을 요구하는 연구 프리뷰다. 대화형 PTY 기동은 확인했지만, 일반 입력창에만 메시지를 넣을 수 있는 채널은 검증되지 않았다. [CLI 참조](https://code.claude.com/docs/en/cli-reference) · [Channels 참조](https://code.claude.com/docs/en/channels-reference)
- [ ] Channels 후속 확인: 공식 커스텀 채널 경로는 stdio MCP 서버가 보내는 `notifications/claude/channel`이다. 이 경로는 PTY 키 입력과 분리돼 있다. 프리뷰에서 커스텀 채널은 개발 플래그와 시작 확인이 필요하고, Team·Enterprise 조직은 Channels를 별도로 허용해야 한다. 현재 앱의 HTTP MCP 연결에서 전달 성공은 확인되지 않았다. 채널을 사용할 수 있는 검증 세션에서 선택한 세션에만 이벤트가 도착하고 권한 확인에는 응답이 입력되지 않는지 확인한 뒤 제품 적용을 결정한다. [Channels 설정](https://code.claude.com/docs/en/channels) · [Channels 참조](https://code.claude.com/docs/en/channels-reference)

## 11. 후속 개선 후보

아래 항목은 캔버스 후속 개선 범위다. 1–7번은 구현했다. 8번은 개발·검증 모드에서 사용할 수 있다. 배포 빌드 활성화 조건은 §10을 따른다. 기본 완료 기준은 §8을 따른다.

| 우선순위 | 기능 | 사용자 동작 및 확인 기준 |
| --- | --- | --- |
| 1 | 버튼별 동작 안내 | 클릭 전에 로컬 패널 열기, 등록 API 조회, Agent 요청 초안 생성 중 어느 동작인지 표시한다. Agent가 작업 중이거나 권한 응답을 기다려 요청이 차단되면 버튼 근처에 이유를 표시한다(§4.11–§4.13). |
| 2 | `verify:live` 구현 | 실제 앱과 PTY 안의 대화형 Claude Code를 사용한다(D15). `Orders` 탭에 **저장된 상세 열기**, **최신 배송 상태 조회**, **Agent에게 주문 설명 요청**을 배치한다. MCP 연결, 폼 제출, 제출 후 패널 열기, 등록 API 결과 표시, Agent 초안 복사와 터미널에서의 수동 전송을 한 흐름에서 확인한다. 배송 상태 조회에는 테스트용 등록 API를 사용한다. |
| 3 | API 조회 상태와 재시도 | 조회 중, 실패, 마지막 성공 시각을 표시한다. 다시 조회에 실패해도 직전 성공 결과를 계속 볼 수 있으며 사용자가 재시도할 수 있다(§4.13). |
| 4 | 대기 중인 요청으로 바로 이동 | 세션의 응답 대기 건수를 표시하고 선택한 요청의 폼이 있는 페이지나 패널로 이동한다. 대기 중인 폼 때문에 페이지를 삭제할 수 없을 때도 해당 폼으로 이동할 수 있다(§4.10–§4.11). |
| 5 | 삭제 실행 취소 | 페이지나 패널을 삭제한 직후 실행 취소로 복구할 수 있다. 페이지를 복구하면 함께 삭제된 카드도 되살린다(§4.10–§4.11). |
| 6 | API 등록·연결 확인 화면 | 앱 설정에서 읽기 API를 등록하고 시험 호출할 수 있다. 시험 호출로 연결 여부와 응답 스키마 일치 여부를 보여준다. 앱 재시작 없이 등록 변경을 반영한다(§4.13). |
| 7 | 세션별 액션 기록 | 어떤 카드에서 폼을 제출했는지, API 조회가 성공했는지 시간순으로 표시한다. Agent 요청은 앱이 관찰한 `초안 복사됨`을 기록한다(§4.12–§4.13). |
| 8 | Agent 요청 직접 전달 | §10에서 일반 입력창과 권한 확인 창을 구분할 수 있는 전송 경로를 실제 대화형 세션으로 검증한 뒤 활성화한다. Agent가 작업 중이거나 권한 응답을 기다리는 동안은 전송을 차단한다. 큐는 직접 전달을 검증한 뒤 사용 경험을 보고 검토한다(§4.12, §6). |

`Orders`는 `verify:live`의 첫 검증 시나리오다. 삭제 실행 취소는 세션별로 직전 삭제 한 번을 복구하며, 같은 ID로 다시 그린 화면이 있으면 복구를 거부한다. 액션 기록은 열린 앱의 세션에 보관한다.

## 12. 채팅 개선 구현 현황과 후속 작업

현재 구현과 남은 작업을 기능별로 기록한다. 아래의 스트리밍 등 후속 항목은 §7의 MVP 범위 이후에 검토한다. Claude 실행 방식은 D15의 대화형 PTY를 따른다.

| 기능 | 현재 구현 | 남은 작업과 완료 기준 |
| --- | --- | --- |
| 채팅 전송과 탐색 | 전송 직후 말풍선 표시, Claude 수신 확인, 대화 기록과 중복 제거, 실패 복구, 검색, 최신 위치 이동과 새 메시지 수 표시, 초안 복원, 스킬·사용자 명령·`@` 파일 검색을 지원한다. | Claude 답변은 JSONL 기록이 갱신될 때 표시된다. 실시간 스트리밍은 답변이 끝나기 전에 일부 내용을 표시하고, 최종 기록과 합쳐도 중복이 없으며 도구 출력과 권한 화면이 답변에 섞이지 않는지 검증한다. |
| 채팅 대기 목록 | 일반 채팅 초안을 세션별로 저장하고 수정·재정렬·삭제·수동 전송할 수 있다. 수신 또는 종료 훅이 누락되면 사용자가 잠금을 풀 수 있다. | 자동 전송은 일반 채팅만 대상으로 하며, 이전 응답 전체가 끝나고 일반 입력창이 준비됐을 때 한 건씩 보낸다. 응답 실패, 수신 미확인, 권한 요청 중에는 다음 항목이 자동으로 전송되지 않아야 한다. |
| 캔버스에서 Agent에게 요청 | 개발·검증 모드에서 빈 입력창을 확인한 뒤 같은 세션에 요청을 보낸다. 일치하는 Claude 수신 훅으로 카드에 결과를 표시하고, 수신 미확인 상태에서는 자동 재시도하지 않는다. | 최신 macOS 앱에서 주문 요청을 정상 전송하고, 입력창 판별 직후 권한 창이 열리거나 훅이 지연·누락되는 경우에 확인 화면과 선택이 유지되는지 검증한다. 배포 빌드 활성화 조건은 §10을 따른다. |
| 대화 요약·초기화·분기 | `/compact` 결과의 요약 경계를 표시한다. `/clear`의 종료 훅으로 이전 대화를 비우고 새 기록을 연결한다. 답변 지점까지의 대화로 새 탭을 열고 앱 재시작 뒤에도 다시 열 수 있다. `/rewind`는 고른 메시지 앞 답변까지의 대화로 새 탭을 열고 파일은 되돌리지 않는다. | 최신 macOS 앱에서 초기화와 분기를 끝까지 확인한다. `/rewind` 뒤 원본 탭과 작업 폴더 파일이 바뀌지 않았는지 확인한다. |
| 모델·추론 수준·사용량 | 세션별 모델, 추론 수준, 빠른 모드 요청을 저장한다. Claude가 보고한 모델 버전과 사용량을 표시한다. | 빠른 모드의 요청과 실제 적용을 구분할 수 있는 Claude 신호를 확인한다. 실제 활성·비활성 상태를 검증한 뒤 그 결과를 표시한다. |
| MCP 상태와 관리 | `/mcp`에서 작업 폴더의 서버 연결 점검 결과를 확인한다. 현재 세션의 인증·활성화·재연결은 Claude의 기본 화면에서 처리한다. | 채팅에서 현재 세션의 MCP 서버를 직접 관리할 수 있도록 연결한다. 성공·실패 뒤 표시 상태가 실제 세션 상태와 일치하는지 검증한다. |
| 도구 변경 내역 | `Edit`와 구조화된 `Write`의 변경을 미리 보고, Bash 도구 상세에서 실행 전후 훅 사이에 관측된 파일 경로를 확인한다. 실행 전후 캡처에 실패하면(파일이 너무 많거나 읽을 수 없음) 변경 칸을 표시하지 않는다. | Bash 변경의 줄 단위 diff를 제공한다. 같은 폴더에서 다른 세션이나 사용자가 동시에 작업할 수 있으므로 관측된 변경의 작성자를 단정하지 않는다. |

자동 검증과 실제 실행의 범위는 구분한다. Go 및 WebKit 테스트로 상태 처리와 화면 동작을 확인했고, 격리한 실제 Claude PTY에서 `/clear` 종료 훅과 도구 기록을 포함한 분기 재개를 확인했다. 최신 macOS 앱에서의 통합 흐름은 별도로 검증해야 한다. 재현 경로와 실험 결과는 [피처맵](feature-map.md)에 기록한다.
