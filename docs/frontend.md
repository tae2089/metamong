# 프론트엔드

스택: Lit + TypeScript + Vite. 렌더러는 `@a2ui/lit`, `@a2ui/web_core`, `vega-embed`이고, 터미널은 `xterm.js`다. 나머지는 코드에 있다. 코드가 바뀌면 이 문서를 맞춘다.

## 1. 컴포넌트 구조

```
frontend/src/
  main.ts                     # picks the UI language, then mounts <metamong-app>
  i18n.ts                     # locale choice and @lit/localize setup (spec §4.14)
  errors.ts                   # binding error checks and texts by cause code
  generated/                  # lit-localize build output, do not edit
  metamong-app.ts             # session sidebar, "New session" button, reopen, notices, sidebar and panel toggles, session:changed
  metamong-session.ts         # one tab: canvas | agent panel (chat or terminal), reopen button (asks the app with a `reopen` event)
  metamong-notices.ts         # title bar bell, notice list and top-right toasts
  metamong-login.ts           # Claude login card: start, login page link, code, cancel, retry
  metamong-mcp-approval.ts    # .mcp.json server approval card: allow or deny each new server
  notices.ts                  # notice rules and their localStorage copy
  metamong-terminal.ts        # xterm.js wrapper for one session's PTY
  hangul.ts                   # holds the Hangul syllable WebKit types without composition events
  metamong-chat.ts            # conversation view of one session (spec §4.6)
  metamong-find-bar.ts        # search bar the chat and terminal views float at their top right
  text-find.ts                # finds query matches in rendered text as DOM ranges
  metamong-canvas.ts          # card list of one session, Wails event subscription
  metamong-surface-card.ts    # one card, dispatches by kind
  metamong-a2ui-surface.ts    # A2UI renderer for one surface payload
  a2ui.ts                     # restricted catalog and payload checks before A2UI
  metamong-vega-chart.ts      # vega-embed wrapper for one Vega-Lite spec
  vega.ts                     # spec checks before vega-embed
  wails.ts                    # the only module that imports @wailsio/runtime
```

- 컴포넌트 하나에 파일 하나를 둔다. 요소 이름은 `metamong-` 접두사로 시작한다 ([`conventions.md`](conventions.md) §3).
- `@wailsio/runtime`와 생성된 바인딩은 `wails.ts`에서만 import한다. 그래서 테스트와 E2E에서 이 모듈 하나만 바꾸면 된다.
- 상태는 위에서 아래로 속성(property)으로 내려준다. 아래에서 위로는 `CustomEvent`로 올린다.
- 세션마다 `<metamong-session>` 하나를 둔다. 목록에 있는 동안 활성 세션이 아니어도 DOM에서 빼지 않고 숨긴다. 그래서 숨은 세션도 터미널 출력과 대화 메시지를 받는다.
- 세션별 컴포넌트(`terminal`, `chat`, `canvas`)는 `sessionId`를 받아 연결될 때 직접 이벤트를 구독하고, 자기 `session_id`의 이벤트만 쓴다.
- 앱은 `session:changed`를 먼저 구독하고 `SessionService.List()`를 부른다. 로드 중에 온 이벤트가 목록보다 새것이다. 로드 중에 `closed`를 받은 세션은 목록에 있어도 다시 넣지 않는다.
- 대화 화면은 `chat:messages`를 먼저 구독하고 `SessionService.Messages(sessionId)`를 부른다(spec §4.6). 로드 중에 `replace` 묶음이 오면 받은 목록을 버린다. 아니면 목록 순서를 따르되 같은 `id`는 묶음 메시지를 쓰고, 묶음에만 있는 메시지는 끝에 붙인다. 로드가 실패하면 오류 문구를 보이고 이벤트는 계속 받는다. 그 뒤 `replace` 묶음이 오면 대화 전체가 왔으므로 오류 문구를 지운다.
- `New` · `Close` · `Reopen` 실패는 오류 창(`showError`)으로 알린다. 단 앱이 닫히는 중이라 실패한 것(`errors.ts`의 `isAppClosing`, spec §4.7)은 알리지 않는다. 로그인이 없어 실패한 것(`isLoginRequired`, spec §4.2.1)은 오류 창 대신 로그인 카드(`<metamong-login>`)를 띄운다.
- 앱은 연결될 때 `LoginStatus()`를 한 번 부른다. `false`면 세션이 없을 때 빈 화면의 **새 세션** 자리에 로그인 카드를 띄운다. 세션이 있으면 시작할 때는 띄우지 않는다. 세션 시작이 `login_required`로 실패하면 세션이 있어도 주 영역 위에 카드를 덮어 띄운다. 덮은 카드는 닫기 버튼(`aria-label="로그인 닫기"`)으로 닫는다. 상태를 읽지 못하면 카드를 띄우지 않는다. 세션을 시작할 때 Go가 같은 실패를 이유와 함께 알린다. 카드는 `login:changed`를 구독하고 `done`이면 `login-done` 이벤트를 올린다. 앱은 그 이벤트로 카드를 닫는다. 로그인 페이지 링크는 `openURL`(Wails `Browser.OpenURL`)로 시스템 브라우저에서 연다.
- 세션 시작이 `mcp_approval_required`(`isMCPApprovalRequired`, spec §4.2.2)로 실패하면 오류 창 대신 주 영역 위에 MCP 승인 카드(`<metamong-mcp-approval>`)를 덮어 띄운다. 카드는 `PendingMCPServers()`로 결정 없는 서버를 읽고, 서버마다 **허용** · **허용 안 함**을 `DecideMCPServer`로 저장한다. 서버 이름은 텍스트로만 그린다. 남은 서버가 없으면 `mcp-approval-done`을 올리고 앱은 카드를 닫는다. 사용자는 세션 시작을 다시 누른다. 카드는 닫기 버튼(`aria-label="MCP 승인 닫기"`)으로도 닫는다.
- 세션 시작이 `folder_trust_required`(`isFolderTrustRequired`, spec §4.2.3)로 실패하면 오류 창 대신 주 영역 위에 폴더 신뢰 카드(`<metamong-folder-trust>`)를 덮어 띄운다. 카드는 Claude가 작업 폴더에서 파일을 읽고 고치고 명령을 실행할 수 있다고 알리고, **신뢰** 버튼으로 `TrustWorkFolder()`를 부른다. 성공하면 `folder-trust-done`을 올리고 앱은 카드를 닫는다. 사용자는 세션 시작을 다시 누른다. 실패하면 카드에 오류를 보이고 그대로 둔다. 카드는 닫기 버튼(`aria-label="폴더 신뢰 닫기"`)으로도 닫는다. 로그인 카드가 먼저, MCP 승인 카드가 나중이다.
- 창 위 50px은 제목 줄이다. 배경색(`--mm-titlebar`)을 아래 영역과 달리 해 구분한다. 제목 줄의 빈 곳을 누르고 움직이면 창을 끌고, 두 번 누르면 창을 키우거나 되돌린다. 버튼 위에서 누른 것은 끌기로 쓰지 않는다. 네이티브 끌기 영역(`InvisibleTitleBarHeight`)은 쓰지 않는다. 그 영역은 안에 둔 버튼의 클릭까지 창 끌기로 가져간다. Wails의 CSS 끌기(`--wails-draggable`)도 쓰지 않는다. 런타임이 이벤트 대상을 shadow root 밖의 `metamong-app`으로 보아 제목 줄을 구분하지 못한다. 그래서 앱이 `wails.ts`의 `startWindowDrag` · `toggleWindowZoom`으로 런타임에 직접 알린다. 제목 줄 아래 왼쪽에 세션 사이드바, 오른쪽에 세션 화면을 둔다.
- 사이드바 머리에는 "세션" 글자와 "새 세션" 버튼(+)을 둔다. 목록(`role="tablist"`, `aria-orientation="vertical"`)은 세션을 만든 순서로 한 줄씩(`role="tab"`) 보인다. 각 줄은 상태 점, 제목, 상태 글자다. 닫기 버튼(`aria-label="세션 닫기"`)은 그 줄에 마우스를 올리거나 줄 안에 포커스가 있을 때만 보인다.
- 줄에 포커스를 두고 위 · 아래 화살표 키로 이전 · 다음 세션을 고른다. 고른 줄로 포커스도 옮긴다. 끝에서는 멈춘다.
- Cmd+B로 사이드바를 접고 펼친다. 포커스가 터미널이나 입력창에 있어도 동작한다. 한글 입력 상태에서도 같은 키로 동작하도록 글자가 아니라 키 위치(`KeyB`)로 판별한다. 사이드바를 접고 펴는 버튼은 두지 않는다. 접기 상태는 그 viewer의 `localStorage`(`metamong.sidebar`)에 기억한다. 저장소를 못 쓰면 펼친 상태로 시작한다. 접어도 세션 화면은 그대로 동작한다.
- 세션 화면은 창 높이를 끝까지 쓴다. 캔버스가 왼쪽 주 영역을, agent 패널(대화 · 터미널)이 오른쪽을 쓴다. 보기 전환 버튼은 패널 머리에 둔다. 대화 입력창은 패널 맨 아래에 붙는다.
- 제목 줄 오른쪽 끝의 패널 버튼(`aria-label="에이전트 패널"`, `aria-expanded`)이나 Cmd+L로 agent 패널을 접고 펼친다. Cmd+L은 Cmd+B와 같이 키 위치(`KeyL`)로 판별하고, 포커스가 터미널이나 입력창에 있어도 동작한다. 접기 상태는 모든 세션에 같이 적용하고, 그 viewer의 `localStorage`에 기억한다. 저장소를 못 쓰면 펼친 상태로 시작한다. 접어도 패널은 DOM에서 빼지 않고 숨긴다. 그래서 터미널 출력과 대화 메시지를 계속 받는다.
- 캔버스와 패널 사이 경계(`role="separator"`, `aria-label="패널 크기"`)를 끌어 패널 너비를 바꾼다. 경계에 포커스를 두고 왼쪽 · 오른쪽 화살표 키로도 바꾼다(왼쪽이 넓힘). 너비는 280px 이상이고, 캔버스에 최소 320px을 남긴다. 창이 좁아 둘을 함께 지킬 수 없으면 캔버스 320px을 먼저 지키고 패널이 줄어든다. 너비도 모든 세션에 같이 적용하고 `localStorage`에 기억한다. 저장값이 없거나 읽지 못하면 기본 너비(`--mm-panel-width`)로 시작한다. 카드 내용이 넓어도 패널은 창 안에 남고 카드는 캔버스 너비를 넘지 않는다. 넓은 차트는 카드 안에서 가로로 스크롤한다.
- 종료된(`exited`) 세션은 사이드바 줄에 "다시 열기" 버튼(`aria-label="세션 다시 열기"`)을 늘 보인다. agent 패널 머리(`대화 | 터미널` 줄)의 오른쪽 끝에도 같은 일을 하는 새로고침 버튼(`aria-label="세션 다시 열기"`)을 보인다. 사이드바를 접어도 다시 열 수 있게 하기 위해서다. 두 버튼 모두 `exited`가 아니면 보이지 않는다. 다시 열기는 앱 한 곳에서 처리하고, 요청이 끝나기 전 같은 세션을 다시 누르면 무시한다. 세션 화면 위에는 종료 줄을 두지 않는다. 다시 열면 그 세션은 터미널 보기로 돌아간다. 대화 보기의 **다시 열고 이어 하기**로 다시 열 때만 대화 보기에 머문다(spec §4.6).
- 알림(spec §4.7): 앱이 `session:changed`를 받을 때 이전 값과 새 값을 견주어 만든다(`notices.ts`). 이전 값이 실행 중(`exited`도 `closed`도 아님)이고 새 값이 `exited`면 종료 알림이다. 이전 값이 없거나 `exited`였고 새 값이 실행 중이며 `warnings`가 비어 있지 않으면 설정 파일 알림이다. 목록 로드(`List`)로 받은 세션은 알리지 않는다. 목록 로드 중에 받은 변화는 목록이 오면 목록의 값을 이전 값으로 삼아 견준다. 목록에 없는 세션이면 이전 값이 없다. 목록 로드가 실패하면 로드 중의 변화는 알리지 않는다. 다시 열기 요청이 끝나기 전에 받은 그 세션의 변화도 바로 알리지 않고 받은 순서대로 모아 둔다. 요청이 성공하면 모아 둔 변화를 같은 규칙으로 차례대로 견주어 알린다. 그래서 설정 파일 경고를 단 채 시작했다가 바로 끝난 agent는 알림이 둘이다. 요청이 실패하면 모아 둔 변화를 버린다. 요청의 응답이 그 변화보다 먼저 올 수 있다. 성공한 뒤에 오는 변화는 평소처럼 알린다. 실패한 뒤에는 `exited`나 `closed` 변화가 올 때까지 그 세션의 변화를 알리지 않는다. 시작에 실패하면 Go가 `exited`를 마지막으로 보내기 때문이다.
  - 알림 목록은 앱이 가진다. 확인하지 않은 알림만 `localStorage`(`metamong.notices`)에 JSON으로 둔다. 알림 문구는 저장하지 않고 종류(`kind`: `ended` · `settings`)만 둔다. 문구는 그릴 때 현재 언어로 고른다. 그래서 시스템 언어를 바꾸고 앱을 다시 시작하면(spec §4.14) 저장된 알림도 새 언어로 보인다. `kind`가 없는 예전 항목은 저장된 `text`를 그대로 보인다. 새것이 앞이고 100개를 넘으면 오래된 것을 버린다. 읽은 값이 모양에 맞지 않으면 그 항목을 버린다. 저장소를 못 쓰면 이번 실행 동안만 남는다.
  - `metamong-notices`는 제목 줄 패널 버튼 왼쪽에 벨 버튼(`aria-label="알림"`, `aria-expanded`)을 둔다. 확인하지 않은 알림이 있으면 그 수를 벨에 붙인다. 벨을 누르면 목록(`role="dialog"`, `aria-label="알림 목록"`)을 열고 닫는다. Esc나 목록 밖을 누르면 닫는다. 항목마다 "확인"과, 그 세션이 목록에 있으면 "세션으로 이동"을 둔다. 목록 머리에 "모두 확인"을 둔다.
  - 앱이 띄운 뒤 새로 생긴 알림은 창 오른쪽 위에 토스트로 6초 보인다. 토스트의 닫기(`aria-label="알림 숨기기"`)는 토스트만 숨기고 목록에는 남긴다. 저장소에서 읽은 알림은 토스트로 띄우지 않는다.
  - 경로 같은 알림 내용은 텍스트로만 그린다.
- 색은 `frontend/public/style.css`의 `:root` CSS 변수(`--mm-*`)로만 쓴다. 컴포넌트는 색 값을 직접 쓰지 않고 변수를 쓴다.
- Cmd+F(키 위치 `KeyF`)는 앱이 받는다. 패널이 접혀 있으면 펼치고, 활성 세션의 `openSearch()`를 부른다. 세션은 터미널이 보이면(터미널 보기이거나 설정 명령으로 터미널이 열렸을 때) 터미널의, 아니면 대화의 `openSearch()`를 부른다. 검색 막대(`metamong-find-bar`)는 검색어와 위치만 보이고 `find-query` · `find-step` · `find-close` 이벤트를 올린다. 결과를 찾고 강조하는 일은 그 막대를 띄운 보기가 한다.
- 대화 검색은 렌더된 텍스트 메시지 본문(`li[data-chat-id] .message-text`) 중 보이는 것의 텍스트 노드에서 찾는다(`text-find.ts`). 요소에 나뉜 글자(코드 강조 등)도 한 결과로 잡는다. 강조는 CSS Custom Highlight API(`CSS.highlights`)로 그린다. Lit이 가진 DOM을 바꾸지 않기 위해서다. 강조 이름은 대화 요소마다 다르다(`mm-find-<n>`, `mm-find-<n>-current`). `::highlight()` 규칙은 이름을 글자 그대로 써야 하므로 요소마다 `adoptedStyleSheets`에 규칙을 더한다. 검색 중에는 렌더할 때마다 결과를 다시 찾는다. API가 없는 WebKit에서는 강조 없이 결과 사이를 이동만 한다.
- 대화 화면의 도구 메시지는 한 줄 표시다. 메타몽 도구는 이름 대신 뜻을 보인다: `mcp__metamong__render_ui`는 "화면 그리기", `mcp__metamong__request_input`은 "입력 요청". 다른 MCP 도구(`mcp__<서버>__<도구>`)는 `<도구>`만 보인다. 나머지는 이름 그대로다. 실패한 도구는 "(실패)"를 붙인다.

## 2. 캔버스 데이터 흐름

- 시작할 때 `canvas.Service.Surfaces(sessionId)`를 호출해 그 세션의 기존 surface를 그린다. 페이지를 새로 고쳐도 캔버스가 복원된다.
- 이후에는 `surface:changed` 이벤트를 받는다. 이벤트 데이터는 `surface.Surface` JSON(`id`, `kind`, `title`, `payload`, `revision`, `layout`, `page`, `display`, `input`)이다.
- 같은 `id`는 기존 카드를 갱신하고, 새 `id`는 끝에 카드를 추가한다. Go `Store`의 순서 규칙과 같다.
- `revision`은 `Store`가 쓰기마다 올리는 번호다. 동시 렌더의 이벤트와 초기 목록은 순서가 뒤바뀔 수 있다. 그래서 카드는 `revision`이 더 클 때만 바꾼다.
- 초기 목록 로드가 실패하면 빈 상태가 아니라 오류 문구를 보인다. 이벤트는 계속 받는다.
- 이벤트 이름 문자열은 Go 상수 `canvas.EventSurfaceChanged`와 같아야 한다.
- 나머지 앱 이벤트(`terminal:output`, `agent:status`, `input:closed`, `form:submit`, `form:cancel`, `form:rejected`)의 이름과 payload는 spec §4.5가 기준이다. Go 상수는 `internal/desktop`의 `Event*`다.
- 초기 로드와 이벤트가 겹쳐도 결과가 같아야 한다. 같은 surface를 두 번 적용해도 카드가 하나다.
- 카드 배치(spec §4.9)는 `canvas-layout.ts`의 순수 함수가 정한다. 캔버스는 surface 목록이 바뀔 때마다 페이지별로 `arrange`를 적용한다. `display: "panel"`인 surface는 그리드에서 제외한다. 사용자 배치를 저장할 때 페이지를 같이 기록하고, 카드가 다른 페이지나 패널로 바뀌면 이전 배치를 지운다.
- 페이지 전환은 같은 페이지에 남은 폼의 입력을 유지한다. 다른 페이지의 대기 중 폼은 “폼으로 이동” 버튼으로 연다(spec §4.10).
- 끌기는 카드가 시작하고 캔버스가 처리한다. 카드는 제목 줄(버튼 제외)이나 크기 손잡이에서 누르면 `card-grab`(`{mode, pointerId, x, y}`)을 올린다. 캔버스는 누른 순간의 배치를 기억하고, 끄는 동안 `window`의 `pointermove`로 그 배치에서 몇 칸 움직였는지 계산한다. 끄는 카드는 고정하고 나머지를 다시 쌓는다. `pointerup`이면 빈 행을 없애고, 배치가 바뀌었으면 `localStorage`(`metamong.canvasLayout.<session_id>`)에 저장한다. `pointercancel`이면 누르기 전 배치로 되돌린다. 누른 포인터가 아닌 포인터의 이벤트는 무시한다. 끄는 동안 surface가 바뀌면 누른 순간의 배치에 `arrange`를 다시 적용해, 새 카드도 칸을 받고 끄던 미리보기는 그대로 둔다. 연결이 끊기면 `window` 리스너를 뗀다.
- 캔버스 너비는 `ResizeObserver`로 본다. 600px보다 좁으면 카드에 `order`로 배치 순서를 주고 한 줄씩 쌓으며, 카드에 끌기와 손잡이를 끈다.
- 세션 닫기(`Close`)가 성공하면 앱이 그 세션의 저장 배치를 지운다.

## 3. A2UI

- `kind: "a2ui"` 카드는 `metamong-a2ui-surface`가 그린다. payload는 surface 전체를 그리는 A2UI v1.0 메시지 목록이다(spec §5.1).
- `MessageProcessor`는 `@a2ui/web_core/v1_0`에서 가져와 `STRICT_VALIDATION`으로 만든다. 검증 오류는 `processMessagesWithErrors`로 받아 카드에 `role="alert"`로 표시한다. 오류가 하나라도 있으면 surface를 그리지 않는다.
- 카탈로그는 기본 카탈로그를 `Catalog.derive`로 줄인 것이다(`a2ui.ts`). id는 기본 카탈로그와 같다. 외부 URL을 불러오거나 여는 `Image` · `Video` · `AudioPlayer`와 `openUrl` 함수를 뺀다. 그래서 이것을 쓴 payload는 검증 오류가 된다.
- 메시지를 넣기 전에 payload가 배열인지, JSON 값이 20,000개 이하인지, 각 메시지가 가리키는 `surfaceId`가 카드의 `surface_id`와 같은지 검사한다.
- 새 payload(더 큰 `revision`)가 오면 `MessageProcessor`를 새로 만든다. 이전 surface는 통째로 버린다. spec §5.1의 `deleteSurface` 뒤 다시 만들기와 결과가 같다. 입력 중이던 폼 값은 남지 않는다.
- `@a2ui/lit`의 `<a2ui-surface>`로 그린다. 이 요소는 light DOM에 그리므로 카드의 shadow DOM 안에 들어간다.
- `MessageProcessor`의 action 리스너가 A2UI 버튼의 `action`(`event`)을 받는다. `metamong-a2ui-surface`는 이를 `metamong-action` 이벤트(`{name, context}`)로 올린다. `context`는 데이터 바인딩(`{"@path": ...}`)이 풀린 값이다. `functionCall` action은 로컬에서 실행되고 이벤트가 되지 않는다.
- 일반 카드와 대기 중이거나 끝난 폼의 `open` action은 `context.surface_id`를 캔버스에 전해 세부 패널을 연다. 폼 제출 이벤트와 Agent 메시지는 보내지 않는다(spec §4.11). 1단계의 일반 카드에서는 그 밖의 action을 무시한다.
- 폼 입력 상태는 카드의 `surface.input`이 기준이다(spec §5.2). `waiting` 카드에는 "취소" 버튼을 둔다. `open` 이외의 `metamong-action`은 `form:submit`(`values` = `context`), "취소"는 `form:cancel`을 보낸다. 둘 다 그 카드의 `session_id` · `surface_id` · `revision`을 싣는다. 보내는 동안과 보낸 뒤에는 폼을 잠근다. 보내기가 실패하거나, 보내는 중 같은 `session_id` · `surface_id` · `revision`의 `form:rejected`가 오면 잠금을 풀고 카드에 `role="alert"`로 알린다.
  - `submitted` · `cancelled` · `timeout`: 결과(제출됨 · 취소됨 · 시간 초과)를 보인다. 입력과 로컬 `open` 이외의 버튼을 잠그고 "취소" 버튼은 숨긴다.
  - 제출 결과를 기다리는 동안에는 `<a2ui-surface>` 전체에 `inert`를 건다. 끝난 폼에서는 렌더된 입력과 다른 버튼에 `inert`를 걸고, action을 처리할 때도 `open`만 통과시킨다.
- 캔버스는 `input:closed`를 surface id별로 기억한다. 같은 `revision`의 `waiting` 폼에만 적용한다. 그래서 `input:closed`가 폼보다 먼저 와도 끝난 상태가 이긴다. 같은 `revision`의 두 복사본은 끝난 쪽을 남긴다.

## 4. Vega-Lite

- `kind: "vega-lite"` 카드는 `metamong-vega-chart`가 `vega-embed`로 그린다. A2UI 화면 안의 차트는 `@a2ui/catalog-vegachart`를 쓴다(spec §3, 예정). 이 컴포넌트는 npm에 없어서 `frontend/src/vendor/vegachart/`에 복사한 소스를 쓴다.
- `vega` · `vega-embed`는 크기가 커서 앱과 함께 싣지 않고 첫 차트를 그릴 때 불러온다.
- 그리기 전에 spec을 검사한다(`vega.ts`). 객체가 아니거나 어디든 `url` 키가 있으면 그리지 않고 카드에 오류를 보인다. `values` 안의 행에 있는 `url` 필드도 거절한다. Vega가 `url`을 읽는 자리가 여러 곳이라 위치로 가려내지 않는다. 데이터는 spec 안의 `values`만 쓴다.
- `usermeta`는 지우고 그린다. `vega-embed`는 `usermeta.embedOptions`를 옵션에 합치기 때문이다.
- `vega-embed` 옵션:
  - `mode: "vega-lite"`, `actions: false`, `renderer: "svg"`
  - 모든 `load` · `sanitize`를 거절하는 loader. 검사를 지나친 외부 URL(링크 `href` 등)도 열지 않는다.
- 막는 범위는 [`security.md`](security.md) §4를 따른다.
- 차트 하나의 렌더링 실패는 그 카드에 `role="alert"` 오류를 표시하고 끝난다. 다른 카드에 영향을 주지 않는다.
- 같은 카드를 갱신할 때와 DOM에서 빠질 때 이전 view를 `finalize()`해 리스너를 정리한다. DOM에 다시 붙으면 다시 그린다.
- 그리기마다 새 컨테이너를 쓴다. 늦게 끝난 이전 그리기 결과는 그 컨테이너째 버린다. 그래서 새 차트를 덮지 않는다.

## 5. 터미널

- xterm.js에 PTY 출력 묶음(16ms, base64)을 바이트로 디코드해 `write`로 넣는다. 터미널을 만들기 전에 온 출력은 모아 두었다가 넣는다.
- xterm CSS는 shadow DOM 안에 넣어야 한다. 정적 vendor 파일 `@xterm/xterm/css/xterm.css?inline`을 `unsafeCSS`로 넣는다. agent 데이터에는 `unsafeCSS`를 쓰지 않는다.
- 입력(`onData`)은 바인딩 메서드로 PTY에 쓴다. 쓰기가 실패하면 터미널 위에 오류를 `role="alert"`로 보인다. 다음 쓰기가 성공하면 오류를 지운다.
- 한글 입력: WebKit은 macOS 한글 입력기에 조합(composition) 이벤트를 보내지 않는다. 새 글자를 `insertText`로 넣고 같은 자리를 `insertReplacementText`로 고쳐 쓴다. xterm.js 6은 이 고쳐 쓰기를 버린다. 그래서 `안녕`을 치면 `ㅇㄴ`이 나간다(xtermjs/xterm.js#6284). `hangul.ts`는 xterm보다 먼저(capture) 이 입력을 받는다. 치는 중인 글자는 들고 있다가 아래 때에 `term.input`으로 보낸다.
  - 다음 글자를 넣을 때
  - 수정키(Shift · Ctrl · Alt · Cmd · CapsLock)와 IME 키(keyCode 229)가 아닌 키를 누를 때
  - 붙여넣을 때(xterm은 붙여넣은 글을 `paste` 이벤트로 보낸다)
  - 포커스가 빠질 때

  입력기가 글자를 지우면(`deleteContentBackward`) 들고 있던 글자를 보내지 않고 버린다. 들고 있는 동안 터미널은 그 글자를 커서 칸 위에 밑줄 친 미리보기(`.preedit`)로 겹쳐 그린다. 한글은 두 칸을 차지하므로 미리보기는 두 칸 이상 넓다. 출력 · 크기 변경 · 스크롤로 커서 칸이 옮겨지면 xterm이 다시 그릴 때(`onRender`) 미리보기 자리도 다시 잰다. 보내거나 버리면 미리보기를 지운다. 터미널이 DOM에서 빠질 때 들고 있던 글자는 버린다. 세션이 닫혀 보낼 PTY가 없을 때만 빠지기 때문이다. 조합 이벤트가 오는 입력은 xterm에 그대로 맡긴다.
- 크기 변경(`fit` 후 cols/rows)은 바인딩 메서드로 PTY 크기를 바꾼다 (spec §8-9). `ResizeObserver`가 `fit`을 부른다. 숨은 터미널은 크기가 0이므로 `fit`하지 않는다. 크기가 그대로면 다시 보내지 않는다.
- 활성 탭이 되면 다시 `fit`하고 포커스를 준다.
- 검색은 `@xterm/addon-search`로 한다. 이 addon은 강조를 decoration API로 그리므로 `Terminal`을 `allowProposedApi: true`로 만든다. decoration 색은 `#RRGGBB`여야 해서 테마 변수를 읽어 넘기고, 형식이 다르면 기본 색을 쓴다. 결과 수와 위치는 `onDidChangeResults`로 받는다. 강조 한도(1000개)를 넘으면 위치를 모르므로 막대에 `<수>+`를 보인다. 닫으면 decoration과 선택을 지우고 터미널에 포커스를 준다.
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
  - 앱 · 세션 테스트는 `metamong-terminal`을 `vi.mock`으로 빈 모듈로 바꾼다. xterm.js는 happy-dom에서 믿을 수 없다.
- happy-dom은 canvas · SVG 레이아웃을 완전히 지원하지 않는다. 그래서 vega-embed 실제 그리기와 xterm.js 화면은 Playwright E2E에서 확인한다 ([`verification.md`](verification.md)).
- lint: `wails3 task lint:fe` (ESLint flat config + `eslint-plugin-lit` + Prettier 검사).

## 8. 화면 언어 (spec §4.14)

- 원문은 영어, 번역은 한국어다. `@lit/localize` runtime 모드를 쓴다. 설정은 `frontend/lit-localize.json`이다.
- `main.ts`는 `navigator.languages`로 언어를 고르고(`i18n.ts`의 `preferredLocale`) `setLocale`을 기다린 뒤 `metamong-app`을 불러온다. 실행 중에는 언어를 바꾸지 않는다.
- 화면에 보이는 문구(본문, `aria-label`, `title`, `placeholder`, 대화상자 제목, 에러 문구)는 모두 `msg("English")`로 쓴다. 값을 넣으면 ``msg(str`... ${x} ...`)``다. 한국어 문자열을 소스에 직접 쓰지 않는다.
- `msg()`는 렌더 · 사용 시점에 부른다. `html` 템플릿 안에서는 문자열 부분만 감싼다. ``msg(html`...`)``는 쓰지 않는다.
- 바인딩 에러는 `error.message`를 보이지 않는다. `errors.ts`의 `errorText(err, fallback)`로 `cause.code`에 맞는 문구를 고른다 ([`errors.md`](errors.md) §3).
- 문구를 추가 · 수정하면:
  1. `npm run i18n:extract` -- `xliff/ko.xlf`에 새 문구를 넣는다.
  2. `xliff/ko.xlf`의 새 `<trans-unit>`에 `<target>` 한국어를 채운다.
  3. `npm run i18n:build` -- `src/generated/`를 다시 만든다. 손으로 고치지 않는다.
- `src/generated/`와 `xliff/`는 커밋한다. lint · Prettier는 이 둘을 건너뛴다.
- 테스트 언어: Vitest는 `src/test-setup.ts`에서 `ko`로, Playwright는 `locale: "ko-KR"`로 돈다. 그래서 기존 테스트는 한국어 문구를 검사한다. 영어 화면은 E2E 하나가 따로 확인한다.
