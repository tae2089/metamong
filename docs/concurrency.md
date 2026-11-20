# 동시성과 프로세스 수명

메타몽은 MCP HTTP 요청, PTY 출력, Wails 이벤트, 사용자 입력이 동시에 들어온다. 이 문서는 공유 상태, 고루틴, 종료 규칙을 정한다.

## 1. 공유 상태

- 여러 고루틴이 접근하는 상태는 mutex로 보호한다. 읽기가 많으면 `sync.RWMutex`를 쓴다. 예: `surface.Store`.
- mutex는 보호하는 필드 바로 위에 선언한다.
- 락을 잡은 채로 아래를 하지 않는다.
  - I/O
  - 이벤트 발행(`Emit`)
  - 채널 송신
  - 외부 콜백 호출
- 락 밖으로 내보내는 슬라이스 · 맵 · `json.RawMessage`는 복사한다.
- 공유 상태를 가진 타입에는 동시 호출 테스트를 하나 둔다. 예: `TestStore_ConcurrentUpsert`.

## 2. 고루틴

- 고루틴마다 **소유자**가 있다. 소유자는 고루틴을 시작하고, 멈추고, 끝날 때까지 기다린다.
- 고루틴은 `context.Context`로 멈춘다. 컨텍스트 없이 끝나지 않는 `for {}` 루프를 만들지 않는다.
- 여러 고루틴은 `sync.WaitGroup.Go`로 시작하고 `Wait`로 기다린다. 에러를 모아야 하면 `errgroup`을 검토한다 (새 의존성은 승인 필요).
- 고루틴 안의 에러는 채널이나 결과 구조체로 소유자에게 전달한다. 버리지 않는다.
- fire-and-forget 고루틴은 금지다. 예외가 필요하면 이유를 주석에 적는다.

## 3. PTY 읽기

- 세션마다 PTY 읽기 고루틴은 하나다. 소유자는 `session`이다.
- 읽기 고루틴은 `Read`를 막힌 채로 부르므로 시계를 볼 수 없다. 그래서 읽은 조각을 채널로 묶음 고루틴에 넘긴다. 묶음 고루틴(`session.BatchOutput`)이 조각을 버퍼에 모은다.
- 묶음 고루틴은 16ms마다(`time.Ticker`), 또는 버퍼가 256KiB를 넘으면 바로 프론트엔드로 보낸다(spec §4.1). 빈 묶음은 보내지 않는다.
- PTY `Read`가 `io.EOF`나 에러를 내면 읽기 고루틴은 채널을 닫고 끝난다. 묶음 고루틴은 남은 버퍼를 마지막으로 보내고 끝난다.
- `io.EOF`, `EIO`(macOS에서 자식 쪽이 닫힘), `os.ErrClosed`는 정상 종료다. 다른 에러는 `Close`의 반환 에러에 담아 소유자에게 알린다.
- 쓰기(사용자 입력)와 크기 변경은 읽기 고루틴과 따로 처리한다.

## 3.1 Agent 상태 (spec §4.4)

- Hook 요청은 HTTP 서버 고루틴에서, `exited`는 프로세스 회수 고루틴에서 온다. 둘 다 `statusReporter` 하나를 거친다.
- `statusReporter`의 mutex는 마지막 상태를 지키고 `StatusSink` 호출을 한 번에 하나로 줄 세운다. 그래서 이 mutex는 잠근 채 외부 콜백을 부른다(§1의 예외). `StatusSink`는 빨리 끝나야 하고 `Session`을 다시 부르면 안 된다.
- `transcriptReporter`의 mutex도 같은 예외다. 마지막 transcript 경로를 지키고 `TranscriptSink` 호출을 줄 세운다. `TranscriptSink`도 빨리 끝나야 하고 `Session`을 다시 부르면 안 된다. 서로 다른 경로를 담은 hook이 동시에 오면 어느 쪽이 마지막이 될지는 정하지 않는다.
- `exited`는 `Exited()` 채널을 닫기 전에 알린다. 그 뒤 hook은 무시한다. `statusReporter`가 `exited`를 알릴 때 `transcriptReporter`도 멈추므로, 그 뒤에는 transcript 경로도 알리지 않는다. 잠금 순서는 `statusReporter` 다음 `transcriptReporter`다.

## 3.2 앱 세션 (`desktop.Controller`)

- `Controller.mu`는 탭 목록과 각 탭의 상태(세대, 실행 여부, 제목, 세션)를 지킨다. 잠근 채 `session` 메서드나 `Emitter`를 부르지 않는다.
- 세션 시작(`New` · `Reopen`)은 `session.Start`를 락 밖에서 부른다. 시작하는 동안 탭의 `starting`을 켜 두어 `Reopen`이 겹쳐 돌지 않게 한다.
- 시작이 끝날 때 그 탭이나 `Controller`가 이미 닫혔으면, 시작한 쪽이 방금 만든 세션을 스스로 닫고 오류를 돌려준다. 닫는 쪽이 제한 시간 때문에 먼저 돌아갔어도 세션이 남지 않는다.
- 탭은 시작할 때마다 세대(`gen`)를 올린다. 상태 · transcript 콜백은 자기 세대를 들고 있다. 세대가 다르면 버린다. 그래서 `Reopen` 뒤에 늦게 온 옛 세션의 알림이 새 세션 상태를 덮지 않는다.
- 상태 콜백은 `session`의 상태 락을 잡은 채 불린다(§3.1). 그래서 `Controller.mu`를 잠깐 잡고 이벤트를 보낼 뿐, `session`을 다시 부르지 않는다.
- Agent가 스스로 끝나면 `watch` 고루틴이 `Exited()`를 기다렸다가 `Session.Close`로 정리한다. `Controller.wg`는 `watch`, transcript `Follower.Run`, 진행 중인 세션 시작, 세션 하나 닫기(`SessionService.Close`)를 추적하고, `Controller.Close`가 기다린다. `wg.Add`는 `mu`를 잡고 `Controller`가 아직 닫히지 않았을 때만 부른다. 그래서 `Add`가 `Close`의 기다림과 겹치지 않는다.
- `session:changed`는 `emitMu`로 줄 세운다. 상태를 읽고 보내는 사이에 다른 알림이 끼지 않아 마지막으로 보낸 값이 마지막 상태다. `closed`를 한 번 보낸 탭은 더 보내지 않는다. 락 순서는 `emitMu` 다음 `mu`다.
- 터미널 크기 변경은 탭마다 `resizeMu`로 줄 세운다. 저장한 마지막 크기가 마지막으로 PTY에 적용된다. 락 순서는 `resizeMu` 다음 `mu`다.
- 터미널 입력(붙여넣기 · 제출)은 탭마다 `inputMu`로 줄 세운다. 한 입력의 붙여넣기와 Enter 사이에 다른 입력이 끼지 않는다. 락 순서는 `inputMu` 다음 `mu`다.
- 세션 파일 쓰기와 지우기(spec §4.8)는 `saveMu`로 줄 세운다. 잠근 채 파일 I/O를 한다. 락 순서는 `saveMu` 다음 `mu`다. 지우기는 탭의 `closed`를 켠 뒤에 하고, 쓰기는 `closed`인 탭을 건너뛴다. 그래서 지운 파일이 다시 생기지 않는다.
- 세션을 만들 때만 바로 쓴다. 나머지 변경(sink, chat)은 `saveLater`로 `Controller.wg`가 추적하는 고루틴에 맡긴다. sink는 다른 락을 쥔 채 불리므로 디스크를 기다리지 않는다. 탭마다 쓰기 하나만 줄에 두고, 그 쓰기는 실행 시점의 상태를 읽어 그사이 변경을 함께 담는다.
- Claude 로그인(spec §4.2.1)은 `Controller.login` 하나만 돈다. 시작은 `mu`를 잡고 `login`이 비었을 때만 자리를 차지하고 `wg.Add`를 부른다. 자리는 `watchLogin`이 끝난 뒤 로그인 상태 확인까지 마치고 `endLogin`에서 비운다. 그래서 확인하는 동안 새 로그인이 시작되지 않는다. 자리 차지 · 비우기와 그 `login:changed` 이벤트는 `loginEmitMu`로 한 단계로 묶는다. 끝난 로그인의 이벤트가 새 로그인의 `waiting` 뒤에 오지 않는다. 락 순서는 `loginEmitMu` 다음 `mu`다. 취소(`CancelLogin` · `Controller.Close`)는 `cancelled`를 켜고 로그인 ctx를 끊는다. 상태 확인도 같은 ctx를 쓴다.
- `Controller.Close`는 실행 중인 세션을 시작 중인 세션보다 먼저, 모두 동시에 닫는다. 그다음 `Controller.wg`를 기다린다. 시작 중인 세션 때문에 제한 시간이 끝나도 실행 중인 세션은 이미 닫혔다. `Session.Close`는 두 번째 호출이 첫 호출을 자기 ctx와 상관없이 기다리므로, `Controller.Close`는 세션 닫기도 ctx 안에서만 기다린다. 앱 종료 시간이 세션 수에 비례하지 않는다.
- `waitGroup`은 제한 시간이 끝나면 먼저 돌아가고, `wg`를 기다리는 고루틴 하나를 남긴다. `wg`의 고루틴은 모두 자기 닫기 제한 시간 안에 끝나므로 이 고루틴도 끝난다(§1의 예외).

## 3.3 transcript 읽기 (`transcript.Follower`)

- `Run`을 부른 쪽이 소유자다. 컨텍스트를 취소하고 `Run`이 돌아올 때까지 기다린다. `Run`은 돌아오기 전에 연 파일을 닫는다.
- `SetPath`는 어느 고루틴에서나 부를 수 있고 막히지 않는다. 경로는 mutex로 지키고, 용량 1인 채널로 `Run`을 깨운다. 이미 깨운 신호가 있으면 보내지 않는다. `Run`은 깨어날 때 마지막 경로만 읽는다.
- 읽기 상태(파일, 위치, 남은 줄)는 `Run` 고루틴만 쓴다. 락이 없다.
- `emit`은 `Run` 고루틴에서만, 락 없이 부른다. 그래서 호출은 줄을 선다. `emit`이 오래 막히면 다음 확인이 늦어진다.

## 4. 대기 중 요청 (`request_input`, 예정)

- 대기 중 요청은 `surface_id`를 키로 하는 맵에 둔다. 맵은 mutex로 보호한다.
- 요청 하나는 아래 중 **정확히 한 번** 끝난다. 두 번 끝내지 않는다.
  - 제출
  - 취소
  - 시간 초과
  - 같은 `surface_id` 재요청
  - 세션 종료
- 결과 채널은 버퍼 1을 둔다. 결과를 보내는 쪽이 받는 쪽 때문에 막히지 않게 한다.
- 시간 초과는 `context.WithTimeout`으로 만든다. 기본값은 3300초다(spec §5.2).
- 핸들러는 요청 컨텍스트 취소(클라이언트 연결 끊김)도 감지해 대기를 끝낸다.

## 5. 종료 순서 (spec §4.3)

세션 종료는 아래 순서를 따른다. 각 단계는 제한 시간을 둔다.

1. Claude Code의 프로세스 그룹에 종료 신호를 보낸다. Claude Code가 띄운 프로세스도 이 그룹에 있다. 그룹 전체가 끝날 때까지 기다리고, 제한 시간 안에 끝나지 않으면 그룹 전체를 강제 종료한다. Claude Code만 먼저 끝나도 남은 프로세스를 기다린다. 커널은 그룹이 비었다는 알림을 주지 않으므로 짧은 간격으로 확인한다. 스스로 새 세션(`setsid`)으로 빠져나간 프로세스는 그룹 신호가 닿지 않는다.
2. 대기 중인 `request_input`을 모두 `cancelled`로 끝낸다.
3. PTY를 닫고 읽기 · 묶음 고루틴이 끝날 때까지 기다린다.
4. 진행 중인 MCP 호출(GET 스트림 제외)과 hook 요청이 끝날 때까지 기다린 뒤 MCP 서버를 `Shutdown(ctx)`로 닫는다. `Shutdown`은 열린 스트림의 컨텍스트를 취소하므로, 먼저 닫으면 2단계의 `cancelled` 결과가 끊긴다.
5. 임시 MCP 설정 파일과 hook 설정 파일을 삭제한다.

앱 종료는 세션 종료를 먼저 끝낸 뒤 Wails 앱을 끝낸다. 자식 프로세스를 남기지 않는다.

짧게 실행하는 Claude 명령(`claude mcp list`, `claude mcp get`)은 자기 프로세스 그룹에서 실행한다. 제한 시간이 지나거나 취소되면 그룹 전체를 강제 종료한다. 이 명령이 상태 확인을 위해 띄운 MCP 서버가 남지 않게 하기 위해서다.

## 6. 누수 확인

- 세션 시작 · 종료를 테스트한 뒤 고루틴과 자식 프로세스가 남지 않는지 확인한다. 도구는 `go.uber.org/goleak` 도입을 검토한다 (예정, 승인 필요).
- 테스트에서 시작한 서버 · 고루틴은 `t.Cleanup`으로 정리한다.

## 7. 검사

- 모든 Go 테스트는 `-race`로 돈다. `wails3 task test:go` = `go test -race . ./internal/...`.
- `time.Sleep`으로 동기화하는 테스트를 쓰지 않는다. 채널, `WaitGroup`, 가짜 시계로 기다린다.
