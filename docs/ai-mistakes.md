# AI가 자주 하는 실수

AI 에이전트가 이 레포에서 저지르기 쉬운 실수 목록이다. 실제로 일어난 실수는 날짜와 함께 추가한다. 초기 항목은 예상한 실수다.

## Wails v3

- v2 API(`wails.Run`, `runtime.EventsEmit(ctx, ...)`, `Bind: []interface{}`)를 쓴다. 이 레포는 v3다. `application.New`, `application.NewService`, `app.Event.Emit`를 쓴다.
- 바인딩 서비스에 상태 변경 메서드를 추가한다. 바인딩 메서드는 WebView에서 모두 호출할 수 있다 ([`architecture.md`](architecture.md) §3).
- `frontend/bindings/`의 생성 파일을 직접 고친다. 바인딩은 `wails3 generate bindings`로 다시 만든다.
- `//go:embed all:frontend/dist`가 빈 디렉터리 때문에 실패하는 문제를 embed 줄을 지워서 해결한다. 프론트엔드를 먼저 빌드해야 한다.
- `task`가 설치된 것으로 가정한다. 진입점은 `wails3 task`다.

## Go

- `%v`로 에러를 감싸 `errors.Is`를 깨뜨린다 ([`errors.md`](errors.md) §2).
- 락을 잡은 채로 `Emit`을 호출한다 ([`concurrency.md`](concurrency.md) §1).
- `context` 없이 끝나지 않는 고루틴을 만든다. 예: 템플릿의 `for { Emit; Sleep }` 루프.
- 테스트에서 `time.Sleep`으로 동기화한다.
- 내부 슬라이스 · `json.RawMessage`를 복사하지 않고 돌려준다.

## MCP

- 취소 · 시간 초과를 도구 오류(`IsError`)로 돌려준다. spec §5.2에서 이 둘은 정상 결과다.
- 토큰을 `==`로 비교하거나 로그에 남긴다 ([`security.md`](security.md) §2–3).
- 서버를 `localhost`나 `:0`에 바인딩한다. `127.0.0.1:0`이어야 한다.
- MCP elicitation으로 입력을 받으려 한다. spec §5.2에서 금지했다.
- go-sdk API를 다른 SDK(`mark3labs/mcp-go`) 이름으로 쓴다. 이 레포는 `modelcontextprotocol/go-sdk`를 쓴다.
- 임시 MCP 설정 파일에 토큰 값을 직접 쓴다. `${METAMONG_MCP_TOKEN}` 참조만 쓴다.

## Lit / 프론트엔드

- agent payload를 `unsafeHTML`로 넣는다.
- `@a2ui/catalog-vegachart`를 npm으로 설치하려 한다. npm에 없다. `frontend/src/vendor/vegachart/`를 쓴다.
- A2UI `MessageProcessor`를 `STRICT_VALIDATION` 없이 만든다. 모르는 컴포넌트가 통과한다.
- `@wailsio/runtime`를 여러 컴포넌트에서 import한다. `wails.ts` 한 곳에서만 import한다 ([`frontend.md`](frontend.md) §1).
- vega view를 `finalize()`하지 않고 갈아끼워 리스너를 누수한다.
- shadow DOM 내부 구조를 테스트에서 검사한다.

## 테스트 일반

- 테스트를 통과시키려고 assert를 약하게 만든다.
- 구현 세부(호출 횟수, private 필드)를 검사하는 테스트를 추가한다 ([`principles.md`](principles.md) §1).
