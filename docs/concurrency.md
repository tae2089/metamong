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

- `Start`는 `session.Start`를 락 밖에서 부른다. 끝날 때까지 `starting` 채널을 열어 두고, `Close`는 이 채널이 닫히기를 기다린다.
- `Start`가 끝날 때 `Close`가 이미 불렸으면, `Start`가 방금 만든 세션을 스스로 닫고 `ErrClosed`를 돌려준다. `Close`가 제한 시간 때문에 먼저 돌아갔어도 세션이 남지 않는다.
- 터미널 크기 변경은 `resizeMu`로 줄 세운다. 저장한 마지막 크기가 마지막으로 PTY에 적용된다. 락 순서는 `resizeMu` 다음 `mu`다.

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

## 6. 누수 확인

- 세션 시작 · 종료를 테스트한 뒤 고루틴과 자식 프로세스가 남지 않는지 확인한다. 도구는 `go.uber.org/goleak` 도입을 검토한다 (예정, 승인 필요).
- 테스트에서 시작한 서버 · 고루틴은 `t.Cleanup`으로 정리한다.

## 7. 검사

- 모든 Go 테스트는 `-race`로 돈다. `wails3 task test:go` = `go test -race . ./internal/...`.
- `time.Sleep`으로 동기화하는 테스트를 쓰지 않는다. 채널, `WaitGroup`, 가짜 시계로 기다린다.
