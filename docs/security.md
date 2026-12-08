# 보안

위협 모델: 같은 PC의 다른 프로세스가 MCP 서버를 호출하거나, agent가 보낸 payload가 WebView에서 코드를 실행하거나, 토큰이 디스크 · 로그에 남는 것. 기준은 spec §5.3과 §6이다.

## 1. MCP 서버 노출

- `127.0.0.1:0`에만 바인딩한다. `0.0.0.0`, `localhost`, 빈 호스트(`:port`)를 쓰지 않는다. `localhost`는 IPv6나 다른 주소로 풀릴 수 있다.
- 포트는 OS가 고른 임의 포트다. 고정 포트를 쓰지 않는다.
- 세션이 끝나면 서버를 닫는다.

## 2. 세션 토큰

- 토큰은 세션마다 `crypto/rand`로 새로 만든다. 32바이트 이상이다. `math/rand`를 쓰지 않는다.
- 자식 프로세스에는 환경변수 `METAMONG_MCP_TOKEN`으로만 넘긴다.
- 임시 MCP 설정 파일에는 토큰 값 대신 `${METAMONG_MCP_TOKEN}` 참조만 적는다. Hook 설정 파일(`--settings`)도 `$METAMONG_MCP_TOKEN` 참조와 `allowedEnvVars`만 적는다. 두 파일 모두 권한은 `0600`이고, 세션 종료 때 삭제한다.
- 세션 저장 파일(spec §4.8)에는 토큰 · 포트를 넣지 않는다. Agent가 그린 payload가 들어가므로 폴더는 `0700`, 파일은 `0600`이고, agent 작업 폴더(`~/.metamong`) 밖인 사용자 설정 폴더에 둔다. 되살릴 때 surface는 다시 검사하고, transcript 경로도 spec §4.6 조건으로 다시 검사한다.
- 토큰 환경변수 이름에 Claude Code가 자격 증명으로 다루는 이름(`ANTHROPIC_AUTH_TOKEN` 등)을 쓰지 않는다.
- 토큰 값은 로그, 에러 메시지, 도구 결과, 이벤트 데이터, 패닉 메시지에 넣지 않는다. 요청 헤더를 통째로 로그에 남기지 않는다.

## 3. 토큰 검증

- 모든 MCP 요청과 hook 요청(`/hooks/<event>`)은 같은 토큰 middleware(`mcpserver.RequireToken`)를 거친다. middleware를 거치지 않는 경로를 만들지 않는다.
- Hook 요청 본문은 로그에 남기지 않는다. 이벤트는 URL 경로로만 구분한다. 본문은 1MiB로 제한하고 `transcript_path`를 읽는다. Bash 명령과 Edit·Write·MultiEdit 입력, `ExitPlanMode` 계획은 해당 세션의 권한 대기 카드에 사용한다. 권한 결정은 설정 파일에 허용 규칙을 쓰지 않는다. 사용자가 **세션 동안 허용**을 고를 때만 Claude 메모리에 `destination: session` 규칙을 하나 더하며, Bash는 와일드카드·명령 구분자가 없는 명령 하나, 편집은 파일 편집 도구로 한정한다(spec §4.6). `AskUserQuestion`은 같은 세션에 질문을 표시하고 검증된 선택값을 원래 HTTP 요청에 돌려준다. 권한 결정은 설정 파일에 남는 지속 허용 규칙을 생성하지 않는다.
- transcript 경로는 절대 경로, `.jsonl`, 심볼릭 링크를 푼 실제 경로가 `<Claude 설정 폴더>/projects/` 아래일 때만 연다(spec §4.6). 경로 값은 로그에 남기지 않는다. 대화 화면으로는 spec §4.6이 정한 필드만 크기를 제한해 보낸다. 도구 입력은 `detail` 한 줄(500 바이트)과 편집 미리보기만, 결과 본문은 `output`(4 KiB)만 보낸다. `Read`·편집 도구·서브에이전트의 결과 본문은 보내지 않는다. 명령 줄과 `Bash`·`Grep` 출력은 사용자가 같은 세션의 터미널에서 이미 보는 글이고 앱 밖으로 나가지 않으므로 보낸다. 파일 본문을 통째로 다시 보이지 않으려고 `Read`는 뺀다. 모두 Lit 텍스트 바인딩으로만 그린다. 결과 링크는 `http`·`https`만 사용자가 누를 때 기본 브라우저로 열고, 앱 안에서 불러오지 않는다.
- 비교는 `crypto/subtle.ConstantTimeCompare`로 한다. `==`, `bytes.Equal`, `strings.EqualFold`를 쓰지 않는다.
- 헤더가 없거나, `Bearer ` 형식이 아니거나, 값이 틀리면 401로 거부한다. 거부 응답에 기대 값의 힌트를 넣지 않는다.
- 검증 실패를 통과로 처리하는 분기(fail-open)는 [Bug]다.

## 4. 렌더링하는 payload

agent payload는 **신뢰하지 않는 입력**이다.

- 크기 제한을 둔다. 요청 본문은 8 MiB(`mcpserver.MaxRequestBodyBytes`)까지다. go-sdk의 `StreamableHTTPOptions.MaxRequestBodyBytes`가 읽는 동안 `http.MaxBytesReader`로 막고, 넘으면 413을 돌려준다.
- 백엔드는 JSON 문법, `kind`, 필수 필드를 검증한다. `kind: "vega-lite"`는 payload가 객체인지, 어디에도 `url` 키가 없는지도 본다. 걸리면 agent가 오류 결과를 받는다(spec §5.3). 현재 `surface.Surface.Validate`가 이 일을 한다.
- 프론트엔드는 payload를 A2UI 렌더러(`@a2ui/lit`)와 vega-embed로만 그린다.
  - `innerHTML`, `unsafeHTML`, `unsafeSVG`, `eval`, `new Function`을 쓰지 않는다.
  - payload 안의 스크립트, 임의 HTML, 외부 URL을 렌더링하지 않는다.
- A2UI 위험 요소:
  - 기본 카탈로그의 `Image` · `Video` · `AudioPlayer`는 payload의 URL을 불러오고, `openUrl` 함수는 URL을 연다. 캔버스는 이 셋과 `openUrl`을 뺀 카탈로그로 검증하고 그린다 ([`frontend.md`](frontend.md) §3). 백엔드는 아직 A2UI 내용을 검사하지 않는다.
  - A2UI가 의존하는 Zod 3에는 검증 중 메모리 사용량을 제한하는 [보안 패치](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)가 npm에 출시되지 않았다. 캔버스는 검증 전에 카드 하나의 메시지 목록에 포함된 JSON 값을 20,000개로 제한한다(spec §5.1). 저장된 카드를 복원할 때도 같은 검사를 적용한다.
  - `MessageProcessor`는 `STRICT_VALIDATION`으로 만든다. 기본 검증은 카탈로그에 없는 컴포넌트도 통과시킨다.
- Vega-Lite 위험 요소:
  - `data.url`을 막는다. 데이터는 spec 안의 `values`만 허용한다. 세 곳에서 막는다: 백엔드 검사(`surface.Surface.Validate`)와 프론트엔드의 그리기 전 검사가 `url` 키가 있는 spec을 거절하고, vega-embed loader가 모든 `load` · `sanitize`를 거절한다 ([`frontend.md`](frontend.md) §4).
  - Vega expression(`signal`, `expr`, `calculate`, `filter`)은 Vega 인터프리터 안에서 평가된다. `vega-interpreter` 기반 CSP 호환 모드를 검토한다 (예정).
  - `href` 채널과 `usermeta`로 링크 · 설정을 주입하지 못하게 한다. `usermeta`는 그리기 전에 지우고, `href` 링크는 loader의 `sanitize`가 거절한다.
- 대화 보기의 transcript 텍스트(사용자·Claude 메시지, `thinking` 생각 내용)는 Lit 텍스트 바인딩으로만 그린다. 생각 내용은 사용자가 Claude Code 터미널에서도 볼 수 있는 같은 세션 내용이므로 화면에 보낸다. 다만 Claude가 읽은 파일 내용을 인용할 수 있으므로 16 KiB로 자르고, 로그나 세션 파일에는 남기지 않는다(spec §4.6, §4.7).
- 잘못된 payload 하나가 캔버스 전체를 깨면 안 된다. 카드 단위로 에러를 격리한다 (spec §8-7).

## 5. Wails 바인딩

- 바인딩된 서비스의 공개 메서드는 모두 WebView에서 호출할 수 있다. 그래서 읽기 전용만 바인딩한다. 예외는 아래에 적은 `TerminalService` · `SessionService`와 `canvas.API`의 `Register` · `Check`뿐이다 ([`architecture.md`](architecture.md) §3).
- 세션과 터미널 입력은 `desktop.TerminalService`와 `desktop.SessionService`에 바인딩한다(spec §4.5). WebView에서 코드가 실행되면 agent에 명령을 입력하고 agent를 띄울 수 있다. Agent의 payload와 transcript는 A2UI · vega-embed · 글자로만 렌더한다(§4).
- `canvas.API`는 사용자 설정에 등록된 목적지와 읽기 작업만 호출한다. WebView가 전한 세션, surface revision, 작업 선언과 인자를 모두 검증한다. 자격 증명은 Go에서만 해석한다(spec §4.13).
- `canvas.API.Register`는 WebView가 사용자 설정 파일(`canvas-api.json`)에 쓰는 예외다. 앱 설정 화면의 사용자 동작으로만 부른다. WebView에서 코드가 실행되면 읽기 작업을 하나 더 등록할 수 있으므로 아래로 범위를 줄인다.
  - 파일로 등록한 작업과 같은 URL·쿼리·응답 스키마 검증을 거친다. 목적지는 HTTPS 또는 IP가 루프백인 HTTP만 허용하고 GET만 보내며 리다이렉트는 거부한다.
  - `bearer`를 받지 않는다. 자격 증명이 필요한 작업은 사용자가 파일에 직접 넣는다.
  - 이미 있는 이름은 덮어쓰지 않는다.
- `canvas.API.Check`(시험 호출)는 이미 등록된 작업에만 GET을 보내고 연결 · 스키마 상태만 반환한다. 응답 본문은 돌려주지 않는다.
- `SessionService`는 경로, 명령줄 인자, 환경변수를 받지 않는다. 작업 폴더는 `~/.metamong`으로 고정이다. 폴더 검사와 설정 파일(`.mcp.json` · `.claude/settings*.json`) 경고는 spec §4.2를 따른다. 설정 파일이 있어도 지우지 않고 경고만 한다. 시작을 막지 않는 이유: 사용자가 일부러 넣은 설정일 수 있고, agent가 이 파일을 쓰려면 Claude Code의 파일 쓰기 권한 확인을 거쳐야 한다. 대신 세션이 이미 이 설정을 읽은 뒤에 배너가 뜰 수 있다. `Reopen`은 이번 실행에서 끝난 세션 ID만 받는다. 동시에 실행하는 세션은 8개로 제한한다.
- 로그인 바인딩(`LoginStatus` · `StartLogin` · `SubmitLoginCode` · `CancelLogin`, spec §4.2.1)은 `claude auth status`와 `claude auth login`만 실행한다. 인자를 받지 않는다. `auth status`는 종료 코드만 읽고 계정 정보가 든 출력은 버린다. `SubmitLoginCode`는 공백 없는 출력 가능한 ASCII 1–512자만 받고, 코드를 에러와 로그에 넣지 않는다. `login:changed`의 `url`은 Go가 https이고 호스트가 `claude.com` · `claude.ai` · `anthropic.com`(하위 도메인 포함)이며 사용자 정보와 포트가 없는 주소만 보낸다. 프론트엔드는 이 주소만 시스템 브라우저(`Browser.OpenURL`)로 연다. 다른 주소를 여는 코드는 두지 않는다.
- MCP 승인 바인딩(`PendingMCPServers` · `DecideMCPServer`, spec §4.2.2)은 앱 설정 디렉터리의 `mcp-approvals.json`만 쓴다. 지금 `.mcp.json`에 있는 서버 이름만 받고, 결정은 그 순간 서버 설정의 지문에 묶는다. WebView가 오염되면 `.mcp.json`에 있는 서버를 허용할 수 있다. 이 바인딩은 새 서버를 만들거나 서버 설정을 바꾸지 못하므로, 그 위험은 agent가 이미 `.mcp.json`에 쓸 수 있는 범위(위 `SessionService` 항목)를 넘지 않는다. 서버 설정은 프론트엔드로 보내지 않는다.
- 알림 바인딩(`NotificationService.Notify`, spec §4.7)은 글만 받아 macOS 알림으로 보인다. 경로 · URL · 첨부 · 동작 버튼을 받지 않는다. 제어 문자와 방향 바꾸기 같은 서식 문자는 거절해 알림 글을 꾸미지 못하게 한다. Wails 알림 서비스 자체는 바인딩하지 않는다. 등록하면 WebView가 예약 · 첨부 · 삭제 같은 모든 메서드를 부를 수 있기 때문이다. 호출 횟수는 제한하지 않는다. 오염된 WebView는 알림을 반복해 보낼 수 있지만, 알림은 앱 이름이 붙어 보이고 파일 · 명령 · 세션 상태로 이어지지 않는다. 그 WebView는 이미 세션에 입력을 보낼 수 있으므로 횟수 제한이 막는 위험이 더 크지 않다.
- 첨부 바인딩(`SaveAttachment`, spec §4.6)은 열려 있는 세션의 첨부 폴더(작업 폴더의 `.attachments/run-<무작위>/<session_id>`, 0700)에만 새 파일(0600)을 만든다. 파일 이름은 받은 이름의 마지막 부분에서 안전한 글자만 남기고 무작위 접두어를 붙인다. `os.Root`로 폴더 밖에 쓰지 못하게 하고, 이미 있는 파일은 덮어쓰지 않는다. 파일 하나는 20MiB, 세션 하나는 100개 · 합계 100MiB까지다. 폴더는 세션을 닫거나 앱을 끌 때 지우고, 비정상 종료로 남은 실행 폴더는 다음 실행 때 잠금 파일로 끝난 실행인지 확인한 뒤 지운다. 지우기는 `os.Root`로 첨부 상위 폴더 안에서만 한다. WebView가 오염돼도 이 폴더 밖의 파일을 만들거나 바꾸지 못한다. 이 폴더는 작업 폴더 안에 있어 Claude가 권한 확인 없이 읽으므로, 오염된 WebView가 넣은 파일을 agent가 읽을 수 있다. 이는 `Send`로 agent에 글을 보낼 수 있는 범위를 넘지 않는다. 같은 이유로 agent는 이 폴더를 바꾸거나 지울 수 있고, 다른 세션의 첨부도 읽을 수 있다. 작업 폴더는 모든 세션이 함께 쓰므로 이는 작업 폴더의 다른 파일과 같은 범위다. 작업 폴더가 안전하지 않으면(심볼릭 링크 등, spec §4.2) 첨부 폴더를 만들지 않는다. agent는 `.attachments`나 그 아래 폴더를 작업 폴더 밖을 가리키는 링크로 바꿀 수 있다. 그래서 앱은 시작할 때 연 폴더 핸들(`os.Root`)로만 만들고 쓰고 지우며, 작업 폴더 밖으로 나가는 링크는 따라가지 않는다. 경로가 바뀐 뒤에는 Claude가 받은 경로가 실제 파일과 다를 수 있지만, 작업 폴더 밖의 파일은 만들거나 지우지 않는다.
- 폴더 신뢰 바인딩(`TrustWorkFolder`, spec §4.2.3)은 인자를 받지 않는다. Claude 설정 파일(`~/.claude.json`)에서 고정된 작업 폴더(`~/.metamong`) 항목의 `hasTrustDialogAccepted`만 `true`로 바꾸고 다른 키는 그대로 둔다. WebView가 오염돼도 다른 폴더를 신뢰하게 하거나 다른 설정을 바꾸지 못한다. 설정 파일 내용은 프론트엔드로 보내지 않는다.
- 캔버스 렌더링 코드는 Go 바인딩을 호출하지 않는다. 폼 제출만 정해진 이벤트로 보낸다.
- 백엔드는 폼 제출 이벤트의 `surface_id`가 실제 대기 중인 요청인지 확인한다. 모르는 ID는 무시하고 로그만 남긴다.

## 6. 자식 프로세스

- `exec.Command`에 셸 문자열을 넘기지 않는다(`sh -c` 금지). 인자는 슬라이스로 넘긴다.
- 자식 환경변수는 부모 환경에 필요한 값만 더한다. 토큰을 명령줄 인자로 넘기지 않는다. 명령줄 인자는 `ps`로 보인다.
- 출시판은 검증 변수를 읽지 않는다. `METAMONG_LIVE_CHECK_DIR`(작업 폴더 변경, 세션 저장 끔)와 `METAMONG_LIVE_CANVAS_SEND`(캔버스 자동 제출)는 `livecheck` 빌드 태그로 만든 `verify:live` 바이너리만 읽는다. 태그가 없으면 환경에 값이 있어도 무시한다.

## 7. 비밀값 다루기

- 비밀값을 코드, 테스트 고정값, 문서, 커밋에 넣지 않는다. 테스트 토큰은 테스트 안에서 생성한다.
- 비밀값을 찾으려고 검색 도구를 쓰지 않는다.
- `.env`, `*.pem`, `*.key` 파일은 읽거나 수정하지 않는다. 하네스 훅이 이를 막는다.
