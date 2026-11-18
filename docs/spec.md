# 메타몽 (Metamong) MVP Spec

- 상태: Draft
- 작성일: 2026-11-18

## 1. 개요

메타몽은 AI coding agent가 작업 중에 UI와 차트를 실시간으로 그려 보여주는 macOS 데스크톱 앱이다.
메타몽은 기존 CLI agent(Claude Code)를 감싸서 실행한다. Agent는 메타몽이 제공하는 MCP 도구를 호출해 캔버스에 A2UI 화면이나 Vega-Lite 차트를 그린다.
사용자는 한 창에서 agent 터미널과 캔버스를 함께 본다. 캔버스의 폼에 입력한 값은 agent에게 돌아간다.

## 2. 목표

- Agent가 그린 UI와 차트가 실행 중에 바로 캔버스에 나타난다.
- 같은 화면은 새로 쌓이지 않고 그 자리에서 갱신된다.
- 사용자가 캔버스 폼으로 agent에게 구조화된 입력을 줄 수 있다.
- 사용자가 이미 쓰는 Claude Code의 인증과 요금제를 그대로 쓴다.

## 3. 결정 사항

| # | 주제 | 결정 | 근거 |
| --- | --- | --- | --- |
| D1 | Agent 연결 | 기존 CLI agent를 하위 프로세스로 실행하고, MCP로 렌더링 요청을 받는다 | 기존 agent의 인증, 도구, 품질을 재사용한다. Agent loop를 직접 만들지 않는다 |
| D2 | 화면 구성 | 앱 안의 PTY 터미널과 캔버스를 한 창에 표시한다 | 터미널과 캔버스가 함께 있어야 실시간 경험이 성립한다 |
| D3 | 지원 agent | Claude Code만 지원한다. Agent 연결 계층은 인터페이스로 분리한다 | `--mcp-config` 플래그로 MCP를 주입하므로 사용자 설정 파일을 수정하지 않는다 |
| D4 | 렌더링 형식 | A2UI JSON(UI)과 Vega-Lite spec(차트)만 받는다 | 둘 다 코드 실행이 없는 선언형 데이터라 안전하다. LLM이 Vega-Lite 문법을 잘 안다 |
| D5 | 상호작용 | `render_ui`는 즉시 반환하고, `request_input`은 사용자 제출까지 기다린다 | 표준 MCP 요청과 응답 흐름 안에서 처리한다. 터미널 입력 주입이 필요 없다 |
| D6 | 세션 수 | 단일 세션만 지원한다. 내부 구조에는 세션 ID를 처음부터 넣는다 | 핵심 가치는 단일 세션으로 검증할 수 있다. 다중 세션 확장 비용을 낮춘다 |
| D7 | 대상 OS | macOS만 지원한다. PTY는 인터페이스 뒤에 둔다 | Windows ConPTY 대응 비용을 MVP에서 제외한다 |
| D8 | MCP 연결 | 앱 안에서 `127.0.0.1` 임의 포트로 HTTP MCP 서버를 연다. 세션 토큰으로 인증한다 | 프로세스 하나로 구현이 끝난다. 같은 PC의 다른 프로세스가 끼어드는 것을 막는다 |
| D9 | 캔버스 동작 | `surface_id`가 같으면 그 카드를 갱신하고, 새 ID면 카드를 추가한다 | 차트가 제자리에서 변하고 이력도 남는다. A2UI의 surface 개념과 맞는다 |
| D10 | 앱 프레임워크 | Wails v3 (Go 1.26 이상) | v3.0.0이 2026-10-26 stable로 출시됐다. Go와 프론트엔드 사이 스트리밍과 custom transport를 제공한다 |
| D11 | 프론트엔드 | Lit (`@a2ui/lit`, `@a2ui/web_core`) | A2UI 공식 예제와 vegachart 카탈로그가 Lit 기반 Web Component라 그대로 쓰기 쉽다 |
| D12 | MCP 라이브러리 | `github.com/modelcontextprotocol/go-sdk` v1.x | 공식 SDK다. Streamable HTTP handler와 bearer 토큰 middleware를 제공한다 |
| D13 | 기존 MCP 서버 | `--strict-mcp-config`를 쓰지 않는다. 메타몽 서버를 사용자의 기존 MCP 서버에 추가한다 | 사용자가 평소 쓰던 agent 환경을 그대로 유지한다 |
| D14 | 토큰 전달 | 설정 파일에는 `${METAMONG_MCP_TOKEN}`만 적고, 실제 값은 하위 프로세스 환경변수로 넘긴다 | 토큰이 디스크에 남지 않는다 |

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
- **PTY**: 터미널 입출력, 화면 크기 변경, 프로세스 종료를 처리한다. MVP 구현체는 `creack/pty`다. PTY 출력은 8–16ms 단위로 묶어서 프론트엔드로 보낸다. 이벤트마다 JS를 실행하는 비용을 줄이기 위해서다(wailsapp/wails#6170 참고). 정확한 주기는 처리량을 측정한 뒤 정한다.
- **MCP server**: `go-sdk`의 `mcp.NewStreamableHTTPHandler`로 `render_ui`와 `request_input` 도구를 제공한다. 토큰 검증 middleware로 감싸고, 요청마다 토큰을 상수 시간 비교로 검증한다. 서버 이름은 `metamong`이다. 그래서 도구 이름은 `mcp__metamong__render_ui`, `mcp__metamong__request_input`이 된다.
- **SurfaceStore**: `surface_id`별 최신 payload와 생성 순서를 메모리에 보관한다. 앱을 재시작하면 비워진다.
- **Canvas**: Lit Web Component로 만든다. Surface를 카드로 표시한다. A2UI는 `@a2ui/lit`와 `@a2ui/web_core`의 `MessageProcessor`로 그린다. Vega-Lite는 `vega-embed`로 직접 그린다. 공식 `@a2ui/catalog-vegachart`가 npm에 배포되면 그 패키지로 바꾸는 것을 검토한다. 2026-11-18 기준 아직 배포되지 않았다.

### 4.2 세션 시작 흐름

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

4. PTY 안에서 아래 명령을 실행한다. 메타몽 도구 2개는 미리 허용해서 첫 호출 때 권한 확인 창이 뜨지 않게 한다.

   ```
   claude --mcp-config <temp file> \
     --allowedTools mcp__metamong__render_ui mcp__metamong__request_input
   ```

   하위 프로세스 환경변수:

   | 변수 | 값 | 목적 |
   | --- | --- | --- |
   | `METAMONG_MCP_TOKEN` | 세션 토큰 | 설정 파일의 `${...}` 확장에 쓴다 |
   | `CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` | `0` | `request_input` 대기 중 idle timeout(HTTP 기본 5분)으로 호출이 끊기지 않게 한다 |
   | `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS` | `0` | 2분 넘은 호출이 백그라운드 작업으로 넘어가지 않게 한다 |

5. PTY 출력을 프론트엔드 터미널로 전달한다.

### 4.3 세션 종료 흐름

1. Agent 프로세스에 종료 신호를 보낸다. 제한 시간 안에 끝나지 않으면 강제 종료한다.
2. 대기 중인 `request_input` 호출을 모두 취소 결과로 끝낸다.
3. MCP 서버를 닫는다.
4. 임시 설정 파일을 삭제한다.

## 5. MCP 도구 계약

### 5.1 `render_ui`

캔버스에 surface를 그리거나 갱신한다. 그린 직후 반환한다.

입력:

| 필드 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| `surface_id` | string | 예 | Surface 식별자. 같은 값이면 기존 카드를 갱신한다 |
| `kind` | `"a2ui"` \| `"vega-lite"` | 예 | Payload 형식 |
| `title` | string | 아니요 | 카드 제목 |
| `payload` | object | 예 | A2UI JSON 또는 Vega-Lite spec |

`kind`가 `"a2ui"`이면 `payload`는 A2UI v1.0 메시지 형식을 따른다. 새 surface에는 `createSurface`를, 기존 surface에는 `updateComponents`나 `updateDataModel`을 쓴다. 메타몽은 `surface_id`를 A2UI의 `surfaceId`로 그대로 쓴다.

결과:

- 성공: `{ "surface_id": "...", "status": "created" | "updated" }`
- 실패: payload 검증 오류를 설명하는 오류 결과. Agent가 고쳐서 다시 호출할 수 있도록 원인을 구체적으로 적는다.

### 5.2 `request_input`

A2UI 폼을 띄우고 사용자가 제출하거나 취소할 때까지 기다린다.

입력:

| 필드 | 타입 | 필수 | 설명 |
| --- | --- | --- | --- |
| `surface_id` | string | 예 | 폼을 띄울 surface 식별자 |
| `title` | string | 아니요 | 카드 제목 |
| `payload` | object | 예 | 입력 컴포넌트를 포함한 A2UI JSON |
| `timeout_seconds` | integer | 아니요 | 대기 제한 시간. 기본값은 3300초(55분)다. Claude Code 서버별 `timeout`(1시간)보다 짧게 잡아서 메타몽이 먼저 `timeout` 결과를 돌려준다 |

결과:

- 제출: `{ "status": "submitted", "values": { ... } }`
- 취소: `{ "status": "cancelled" }` (사용자 취소 또는 세션 종료)
- 시간 초과: `{ "status": "timeout" }`

규칙:

- 제출, 취소, 시간 초과 뒤에는 폼을 읽기 전용으로 바꾼다. 같은 폼을 두 번 제출할 수 없다.
- 같은 `surface_id`로 대기 중인 요청이 있으면 이전 요청은 `cancelled`로 끝낸다.
- 폼 제출은 A2UI `action` 메시지로 받는다. 입력값은 `action.context`에서 꺼내 `values`로 돌려준다.
- MCP elicitation은 쓰지 않는다. Claude Code가 elicitation 입력 창을 터미널에 띄우기 때문에 캔버스 폼으로 대신할 수 없다.

### 5.3 공통 규칙

- 토큰이 없거나 틀린 요청은 거부한다.
- 토큰 값은 로그에 남기지 않는다.
- Payload 안의 스크립트, 임의 HTML, 외부 URL 로딩은 렌더링하지 않는다.
- 도구 설명에 `surface_id` 사용 규칙을 적는다. 예: "같은 화면을 갱신할 때는 같은 `surface_id`를 다시 쓴다."

## 6. 보안

- 캔버스는 코드를 실행하지 않는다. A2UI와 Vega-Lite만 데이터로 해석한다.
- Vega-Lite spec이 외부 데이터 URL을 불러오지 못하게 막는다. 데이터는 spec 안에 포함된 값만 허용한다.
- 캔버스 렌더링 코드는 Wails의 Go 바인딩을 호출하지 않는다. 폼 제출만 정해진 이벤트로 백엔드에 전달한다.
- MCP 서버는 `127.0.0.1`에만 바인딩한다.
- 세션 토큰은 세션마다 새로 만든다. 세션 종료 후에는 무효다.
- 임시 MCP 설정 파일은 권한 `0600`으로 만들고, 세션 종료 때 삭제한다. 이 파일에는 토큰 값 없이 `${METAMONG_MCP_TOKEN}` 참조만 들어간다.
- 토큰 환경변수 이름에 Claude Code가 자격 증명으로 취급하는 이름을 쓰지 않는다. 예: `ANTHROPIC_AUTH_TOKEN`. 이런 이름은 원격 `headers`에서 빈 값으로 처리된다.
- 메타몽 MCP 서버가 사용자의 다른 MCP 서버와 함께 로드되므로, 서버 이름 `metamong`이 기존 설정과 겹치지 않는지 실행 전에 확인한다.

## 7. 범위

### 포함

- Claude Code 단일 세션 실행과 터미널 표시
- MCP 도구 `render_ui`, `request_input`
- A2UI와 Vega-Lite 렌더링
- `surface_id` 기반 갱신과 누적
- macOS 빌드

### 제외

- HTML/JS 등 코드 실행 렌더링
- 다중 세션
- Claude Code 외 agent
- Linux, Windows
- 앱 재시작 후 캔버스 이력 보존
- 코드 서명과 공증 자동화 (필요하면 별도 작업으로 정한다)

### 확장 지점

- `AgentLauncher` 구현체 추가로 다른 agent를 지원한다.
- `PTY` 구현체 추가로 다른 OS를 지원한다.
- `session_id` 기반 라우팅으로 다중 세션을 지원한다.

## 8. 완료 기준

1. 앱을 실행하면 Claude Code 터미널이 뜨고, 메타몽 MCP 도구 2개가 자동으로 연결된다. 사용자가 설정 파일을 직접 수정하지 않는다.
2. Agent가 `render_ui`로 Vega-Lite 차트를 그리면 캔버스에 카드가 뜬다.
3. 같은 `surface_id`로 다시 호출하면 새 카드가 생기지 않고 기존 카드가 갱신된다. 새 `surface_id`는 새 카드를 추가한다.
4. Agent가 `request_input`으로 A2UI 폼을 띄우고 사용자가 제출하면, 제출값이 도구 결과로 agent에게 전달된다.
5. 사용자가 폼을 취소하거나 시간이 초과되면 agent는 `cancelled` 또는 `timeout` 결과를 받는다. Agent가 멈춘 상태로 남지 않는다.
6. 토큰 없이 MCP 서버를 호출하면 거부된다.
7. 잘못된 payload를 보내면 agent가 원인을 알 수 있는 오류 결과를 받는다. 캔버스는 깨지지 않는다.
8. 세션을 끝내면 Claude Code 프로세스, MCP 서버, 임시 설정 파일이 모두 정리된다.
9. 터미널 창 크기를 바꾸면 PTY 크기도 함께 바뀐다.

## 9. 조사 결과 (2026-11-18)

| 항목 | 결과 | 출처 |
| --- | --- | --- |
| Wails | v3.0.0 stable 출시(2026-10-26), 최신 v3.1.0(2026-11-01). Go 1.26 이상 필요. v2도 유지보수 중(v2.17.1) | github.com/wailsapp/wails/releases |
| A2UI | 프로토콜 v1.0이 현재 버전(2026-06-08). 웹 렌더러 `@a2ui/lit`, `@a2ui/react`, `@a2ui/web_core` 0.15.0. `@a2ui/catalog-vegachart`는 npm 미배포 | a2ui.org/specification, github.com/a2ui-project/a2ui |
| `--mcp-config` | `type: "http"`, `url`, `headers` 형식. `headers`와 `url`에서 `${VAR}` 확장 지원. 기존 MCP 설정에 추가로 로드됨 | code.claude.com/docs/en/mcp, code.claude.com/docs/en/cli-reference |
| 제한 시간 | `MCP_TOOL_TIMEOUT` 기본값은 약 28시간. 서버별 `timeout`(ms)이 우선함. HTTP idle timeout 기본 5분(`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT`). 2분 뒤 자동 백그라운드 전환(`CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS`) | code.claude.com/docs/en/mcp |
| Go SDK | `modelcontextprotocol/go-sdk` v1.8.0(2026-09-14). 대안 `mark3labs/mcp-go` v1.5.0 | github.com/modelcontextprotocol/go-sdk |

## 10. 남은 확인 항목 (spike)

아래는 문서로 확인하지 못한 항목이다. 구현 초기에 작은 프로토타입으로 확인한다.

- [ ] PTY 출력을 Wails v3로 xterm.js에 보낼 때의 처리량과 묶음 주기. 예: 대용량 `cat` 출력에서 화면 지연이 없는지
- [ ] `@a2ui/web_core` `MessageProcessor`에 agent 없이 로컬 JSON만 넣어 렌더링되는지. `action` 콜백을 받을 수 있는지
- [ ] Claude Code 대화형 모드(`-p` 아님)에서 `--mcp-config`가 동작하는지
- [ ] `--allowedTools`로 메타몽 도구의 권한 확인 창이 실제로 생략되는지
- [ ] `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` 설정 시 대화형 모드에서 `request_input`이 백그라운드로 넘어가지 않는지
- [ ] 사용자 프로젝트에 `.mcp.json`이 있을 때 승인 창이 메타몽 시작 흐름을 막지 않는지
- [ ] wails.io 문서 확인. 조사 시점에 HTTP 403으로 읽지 못했다. macOS 패키징 방법과 v3 권장 여부를 확인한다
