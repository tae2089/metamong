# 프론트엔드

스택: Lit + TypeScript + Vite. 렌더러는 `@a2ui/lit`, `@a2ui/web_core`, `vega-embed`이고, 터미널은 `xterm.js`다. `metamong-terminal`, `metamong-vega-chart`, A2UI 렌더링은 예정이다. 나머지는 코드에 있다. 코드가 바뀌면 이 문서를 맞춘다.

## 1. 컴포넌트 구조

```
frontend/src/
  main.ts                     # mounts <metamong-app>
  metamong-app.ts             # layout: terminal | canvas
  metamong-terminal.ts        # xterm.js wrapper (planned)
  metamong-canvas.ts          # card list, Wails event subscription
  metamong-surface-card.ts    # one card, dispatches by kind (renderers planned)
  metamong-vega-chart.ts      # vega-embed wrapper (planned)
  wails.ts                    # the only module that imports @wailsio/runtime
```

- 컴포넌트 하나에 파일 하나를 둔다. 요소 이름은 `metamong-` 접두사로 시작한다 ([`conventions.md`](conventions.md) §3).
- `@wailsio/runtime`와 생성된 바인딩은 `wails.ts`에서만 import한다. 그래서 테스트와 E2E에서 이 모듈 하나만 바꾸면 된다.
- 상태는 위에서 아래로 속성(property)으로 내려준다. 아래에서 위로는 `CustomEvent`로 올린다.

## 2. 캔버스 데이터 흐름

- 시작할 때 `canvas.Service.Surfaces()`를 호출해 기존 surface를 그린다. 페이지를 새로 고쳐도 캔버스가 복원된다.
- 이후에는 `surface:changed` 이벤트를 받는다. 이벤트 데이터는 `surface.Surface` JSON(`id`, `kind`, `title`, `payload`, `revision`)이다.
- 같은 `id`는 기존 카드를 갱신하고, 새 `id`는 끝에 카드를 추가한다. Go `Store`의 순서 규칙과 같다.
- `revision`은 `Store`가 쓰기마다 올리는 번호다. 동시 렌더의 이벤트와 초기 목록은 순서가 뒤바뀔 수 있다. 그래서 카드는 `revision`이 더 클 때만 바꾼다.
- 초기 목록 로드가 실패하면 빈 상태가 아니라 오류 문구를 보인다. 이벤트는 계속 받는다.
- 이벤트 이름 문자열은 Go 상수 `canvas.EventSurfaceChanged`와 같아야 한다.
- 나머지 앱 이벤트(`terminal:output`, `agent:status`, `input:closed`, `form:submit`, `form:cancel`)의 이름과 payload는 spec §4.5가 기준이다. Go 상수는 `internal/desktop`의 `Event*`다.
- 초기 로드와 이벤트가 겹쳐도 결과가 같아야 한다. 같은 surface를 두 번 적용해도 카드가 하나다.

## 3. A2UI (예정)

- `kind: "a2ui"` payload는 surface 전체를 그리는 A2UI v1.0 메시지 목록이다(spec §5.1). 같은 `surface_id`가 다시 오면 `deleteSurface` 뒤 새로 만든다.
- `MessageProcessor`는 `@a2ui/web_core/v1_0`에서 가져와 `STRICT_VALIDATION`으로 만든다. 검증 오류는 `processMessagesWithErrors`로 받아 카드에 표시한다.
- `@a2ui/web_core`의 `MessageProcessor`에 메시지를 넣고, `@a2ui/lit` 컴포넌트로 그린다. 메타몽의 `surface_id`를 A2UI `surfaceId`로 그대로 쓴다.
- 폼 제출은 A2UI `action` 메시지로 받는다. 값은 `action.context`에서 꺼내 정해진 이벤트로 백엔드에 보낸다.
- 제출 · 취소 · 시간 초과 뒤에는 폼을 읽기 전용으로 바꾼다.

## 4. Vega-Lite (예정)

- `@a2ui/catalog-vegachart`는 npm에 없다. `frontend/src/vendor/vegachart/`에 복사한 소스를 쓴다(spec §4.1). 외부 URL · 표현식 차단은 그 컴포넌트의 embed 함수에서 건다.
- `vega-embed` 옵션:
  - `actions: false`
  - 외부 URL을 막는 loader
- 막는 범위는 [`security.md`](security.md) §4를 따른다.
- 차트 하나의 렌더링 실패는 그 카드에 에러를 표시하고 끝난다. 다른 카드에 영향을 주지 않는다.
- 같은 카드를 갱신할 때는 이전 view를 `finalize()`해 리스너를 정리한다.

## 5. 터미널 (예정)

- xterm.js에 PTY 출력 묶음(16ms, base64)을 디코드해 `write`로 넣는다.
- 입력(`onData`)은 바인딩 메서드로 PTY에 쓴다.
- 크기 변경(`fit` 후 cols/rows)은 바인딩 메서드로 PTY 크기를 바꾼다 (spec §8-9).
- 컴포넌트가 DOM에서 빠지면(`disconnectedCallback`) 터미널을 `dispose()`하고 이벤트 구독을 해제한다.

## 6. 안전 규칙

- agent 데이터를 `innerHTML`/`unsafeHTML`/`unsafeSVG`로 넣지 않는다. Lit 템플릿의 텍스트 바인딩은 자동으로 이스케이프된다.
- `eval`, `new Function`, 동적 `<script>`를 쓰지 않는다.
- 카드 제목(`title`)은 텍스트로만 그린다.

## 7. 테스트

- 컴포넌트 테스트: Vitest + happy-dom. `wails3 task test:fe`.
  - `wails.ts`를 `vi.mock`으로 바꿔 `Surfaces()`의 반환값과 이벤트 발행을 흉내 낸다.
  - 사용자 입장에서 보이는 결과만 검사한다: 카드 수, 순서, 제목, 에러 표시, 폼 읽기 전용 상태.
  - shadow DOM 내부 구조나 private 필드를 검사하지 않는다.
- happy-dom은 canvas · SVG 레이아웃을 완전히 지원하지 않는다. 그래서 vega-embed 실제 그리기와 xterm.js 화면은 Playwright E2E에서 확인한다 ([`verification.md`](verification.md)).
- lint: `wails3 task lint:fe` (ESLint flat config + `eslint-plugin-lit` + Prettier 검사).
