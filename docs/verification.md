# 검증 전략

제품이 spec대로 동작하는지 증명하는 방법이다. 원칙은 **목적을 보장하는 가장 작은 층에서 테스트한다**는 것이다. 경계(HTTP, 프로세스, WebView)는 실제로 띄워서 확인한다.

기능별 화면 진입 경로와 성공 판정은 [피처맵](feature-map.md)에서 찾는다.

## 1. 층

| 층 | 무엇을 증명하나 | 도구 | 명령 | 언제 도나 |
| --- | --- | --- | --- | --- |
| Go 단위 | 검증, 저장 순서, 상태 전이, 에러 종류, 대기 요청 종료 규칙 | `testing`, `-race` | `wails3 task test:go` | 매 변경, `verify` |
| MCP 통합 | 실제 MCP 클라이언트로 HTTP 서버 호출. 토큰 거부, 도구 결과, 오류 결과, `request_input` 제출/취소/시간 초과 | `net/http/httptest` + go-sdk 클라이언트 | `wails3 task test:go` (같은 `go test`) | 매 변경, `verify` |
| 프로세스 수명 | 가짜 agent 명령으로 세션 시작 · 종료. 자식 프로세스 · 임시 파일 · 고루틴 정리 | `testing`, 가짜 실행 파일(`sleep`, 테스트 바이너리). 실제 `claude`는 띄우지 않는다 | `wails3 task test:go` | 매 변경, `verify` (예정) |
| Lit 컴포넌트 | 카드 추가 · 갱신 · 순서, 에러 격리, 폼 읽기 전용 | Vitest + happy-dom, `wails.ts` mock | `wails3 task test:fe` | 매 변경, `verify` |
| E2E | 실제 브라우저에서 화면 흐름. 차트가 실제로 그려지고, 폼 제출 이벤트가 나가고, 터미널이 출력을 보여 준다 | Playwright + 가짜 Wails 런타임 | `wails3 task test:e2e` | 프론트엔드 흐름 변경 시, PR 전 |
| 실제 agent | 실제 `claude`가 MCP 설정을 읽고 도구를 호출하는지 | 앱 + 실제 Claude Code (PTY 안 대화형. `-p` · `--print` 금지, spec D15) | `wails3 task verify:live` | 선택. 릴리스 전, spike 확인 |

`wails3 task verify` = lint + `test:go` + `test:fe` + `.claude/scripts/validate-harness.sh`. E2E와 live는 포함하지 않는다.

## 2. 가짜 Wails 런타임 (E2E)

- Vite에 e2e 모드를 둔다(`vite --mode e2e`, `frontend/vite.config.ts`). 이 모드에서 `./wails` import(`frontend/src/lib/wails.ts`)를 테스트 대역 `frontend/e2e/fake-wails.ts`로 alias한다. 런타임과 바인딩은 `wails.ts`에서만 import하므로 이 모듈 하나만 바꾸면 된다.
- 테스트 대역이 하는 일:
  - `Surfaces()` 응답을 제공한다.
  - 테스트에서 `surface:changed` 이벤트를 발행할 수 있게 한다: `window.__metamong.surface(sessionId, surface)`. 이 surface는 다음 `Surfaces()` 응답에도 들어간다.
  - 프론트엔드가 보낸 이벤트(폼 제출 · 취소, 터미널 입력)를 `window.__metamong.calls`에 기록한다.
  - 폼 제출 · 취소와 `window.__metamong.inputClosed(...)`는 Go 저장소처럼 같은 `revision`의 `waiting` 폼만 끝내고 `input:closed`를 보낸다. 맞지 않으면 `form:rejected`를 보낸다. `window.__metamong.rejectForms(true)`를 부르면 그 뒤 제출 · 취소를 모두 거절한다.
- Playwright(`frontend/playwright.config.ts`)는 이 모드의 dev 서버를 띄우고, 이벤트를 넣은 뒤 화면과 기록을 검사한다. 브라우저는 WKWebView와 같은 엔진인 WebKit이다. 처음 한 번 `npx --prefix frontend playwright install webkit`이 필요하다.
- 대역은 Go 쪽 계약(이벤트 이름, `surface.Surface` JSON 모양)을 따른다. 계약이 바뀌면 대역도 같은 커밋에서 바꾼다.

## 3. MCP 통합 테스트 규칙

- 서버는 `httptest.NewServer`로 띄운다. 토큰은 테스트 안에서 생성한다.
- 클라이언트는 go-sdk의 MCP 클라이언트를 쓴다. JSON-RPC를 손으로 만들지 않는다. 실제 agent와 같은 경로를 탄다.
- `request_input`의 시간 초과는 짧은 `timeout_seconds`나 주입한 시계로 검사한다. 실제로 55분을 기다리지 않는다.
- 테스트 패키지 위치: `internal/mcpserver`의 외부 테스트 패키지 (예정).

## 4. 완료 기준 대응표 (spec §8)

| # | 완료 기준 | 증명하는 층 |
| --- | --- | --- |
| 1 | 앱 실행 시 Claude Code 터미널이 뜨고 MCP 도구 2개가 자동 연결 | 단위(MCP 설정 JSON · 명령 · 환경변수 생성) + `verify:live` |
| 2 | `render_ui`로 Vega-Lite 차트를 그리면 카드가 뜬다 | MCP 통합(이벤트 발행) + E2E(차트 실제 그리기) |
| 3 | 같은 `surface_id`는 갱신, 새 ID는 추가 | Go 단위(`Store`) + Lit 컴포넌트(카드 수 · 순서) |
| 4 | `request_input` 제출값이 도구 결과로 전달 | MCP 통합(대기 → 제출 → 결과) + E2E(폼 제출 이벤트) |
| 5 | 취소 · 시간 초과 시 `cancelled`/`timeout` | Go 단위(종료 규칙) + MCP 통합 |
| 6 | 토큰 없는 호출 거부 | MCP 통합(헤더 없음 · 틀린 토큰 → 401) |
| 7 | 잘못된 payload는 원인 있는 오류 결과, 캔버스는 안 깨짐 | MCP 통합(도구 오류 결과) + Lit 컴포넌트(카드 에러 격리) |
| 8 | 세션 종료 시 프로세스 · MCP 서버 · 임시 파일 정리 | 프로세스 수명(가짜 agent) |
| 9 | 터미널 크기 변경이 PTY 크기에 반영 | 단위(PTY 크기 변경, 실제 `creack/pty`) + E2E(크기 변경 호출 기록) |
| 10 | Agent 상태(`working` · `blocked` · `done` · `exited`) 표시 | 프로세스 수명(가짜 hook 요청 → 상태, 가짜 agent 종료 → `exited`) + `verify:live`(실제 hook 도착) |

새 기능을 만들 때 이 표의 해당 줄 테스트를 먼저 쓴다.

## 5. 하지 않는 것

`wails3 task verify:live`는 임시 작업 폴더와 로컬 주문 API를 띄우고 실제 앱에서 대화형 Claude Code를 실행하는 수동 검증이다. 터미널에 표시되는 프롬프트와 확인 순서를 따른다. 앱을 닫은 뒤 테스트 API가 호출됐고 사용자가 전체 흐름을 확인했을 때 성공한다. 검증 스크립트는 `-tags production,livecheck`로 빌드한다. 이 태그가 있어야 앱이 `METAMONG_LIVE_CHECK_DIR`와 `METAMONG_LIVE_CANVAS_SEND`를 읽는다(security.md §6).

- `METAMONG_LIVE_CANVAS_SEND=1 wails3 task verify:live`는 임시 작업 폴더에 권한 확인 규칙을 추가한다. 자동 제출과 응답을 확인한 뒤 테스트 명령의 Bash 권한 확인 창에서 주문 버튼을 누른다. 확인 창과 선택이 유지되고 새 `[canvas]` 메시지가 없어야 한다. 권한 확인 창이 뜨지 않으면 이 항목은 미검증이다.
- `METAMONG_LIVE_CHAT_PERMISSIONS=1 METAMONG_LIVE_CANVAS_SEND=1 wails3 task verify:live`에서는 대화 보기를 연 채 주문 요청을 확인한다. 스크립트가 안내하는 Bash 명령을 각각 거절, 한 번 허용, 만료시킨다. 앱을 닫으면 임시 검증 파일에 허용한 실행 한 번만 기록됐는지 검사한다.
- 훅 지연과 누락은 각각 `METAMONG_LIVE_HOOK_FAULT=delay`와 `METAMONG_LIVE_HOOK_FAULT=omit`을 위 명령에 추가해 재현한다. 주문 요청에 대한 응답을 확인한 다음 Bash 검증 프롬프트를 입력한다. 검증용 로컬 중계는 그 프롬프트부터 훅 전달을 25초 늦추거나 생략한다. 권한 창이 떠 있고 세션이 **완료**일 때 주문 버튼을 누른다. 창과 선택이 유지되고 초안이 표시되면 차단 성공이다. 지연 모드에서는 **확인 필요**로 바뀔 때까지 기다린다.
- WebKit E2E는 세션 상태가 `done`인 채 터미널에 확인 창이 표시될 때 입력을 차단하는지 확인한다. 실제 macOS 앱에서 관찰한 결과는 spec §10에 기록한다.
- WebView(WKWebView) 자체를 자동화하지 않는다. Wails 런타임은 대역으로 바꾸고, 실제 앱은 `verify:live`와 사람이 확인한다.
- `verify:live`에서 Claude Code가 띄운 하위 프로세스가 새 세션(`setsid`)으로 빠져나가는지 확인한다(`ps -o pid,ppid,pgid,sess`). 빠져나가면 세션 종료의 그룹 신호가 닿지 않는다([`concurrency.md`](concurrency.md) §5 1단계). 그때 프로세스 트리 스냅샷으로 하위 프로세스를 따로 종료하는 방식을 검토한다.
- `verify:live`에서 `--settings`로 넘긴 `http` hook이 로컬 서버에 닿고 `$METAMONG_MCP_TOKEN` 헤더 확장이 되는지 확인한다(spec §10 spike). 관리 설정(`allowManagedHooksOnly`, `allowedHttpHookUrls`)이 있으면 상태가 오지 않을 수 있다.
- 실제 `claude`를 CI에서 돌리지 않는다. 인증과 요금이 필요하다.
- 스냅샷 테스트로 DOM 전체를 고정하지 않는다. 구현이 바뀌면 깨지기 때문이다.
