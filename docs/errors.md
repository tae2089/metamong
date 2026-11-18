# 에러 처리

## 1. 에러 만들기

- 호출자가 종류를 구분해야 하는 에러는 패키지 수준 sentinel로 만든다.

  ```go
  var ErrInvalidSurface = errors.New("invalid surface")
  ```

- 원인을 붙일 때는 sentinel을 `%w`로 감싼다.

  ```go
  return fmt.Errorf("%w: id is required", ErrInvalidSurface)
  ```

- 종류를 구분할 필요가 없는 에러는 `fmt.Errorf`나 `errors.New`로 만든다. sentinel을 미리 만들지 않는다.
- 커스텀 에러 타입은 호출자가 필드를 읽어야 할 때만 만든다.

## 2. 에러 전달

- 다른 패키지에서 받은 에러는 문맥을 붙여 감싼다. 형식은 `fmt.Errorf("verb noun: %w", err)`다.
- `%v`로 감싸지 않는다. `%v`는 `errors.Is` 체인을 끊는다.
- 같은 패키지 안의 단순 전달은 감싸지 않아도 된다. 예: `Store.Upsert`는 `Validate` 에러를 그대로 돌려준다.

## 3. 에러 판별

- 경계(MCP 도구 핸들러, Wails 서비스, 세션 제어)에서만 `errors.Is` / `errors.As`로 판별한다.
- 문자열 비교(`err.Error() == ...`, `strings.Contains`)로 판별하지 않는다.
- 프론트엔드가 종류를 알아야 하는 Wails 서비스 에러는 서비스의 `MarshalError`로 `{"code": ...}`를 붙인다. 프론트엔드는 거부된 Promise의 `cause.code`로 판별하고 메시지 문자열을 보지 않는다. 지금 코드는 `closed`(`desktop.ErrClosed`, spec §4.7) 하나다.
- 테스트는 `errors.Is(err, ErrX)`로 종류를 검사한다. 메시지 전체를 비교하지 않는다.

## 4. 에러를 삼키지 않는다

아래는 [Bug]로 본다.

- `_ = f()` 또는 반환값을 무시해 에러를 버림. 이유가 주석에 없으면 버그다.
- 로그만 남기고 성공처럼 계속 진행함.
- 실패를 기본값(빈 결과, `nil`)으로 바꿔 돌려줌.
- 고루틴 안의 에러가 아무에게도 전달되지 않음.
- `defer f.Close()`를 쓰기 경로에서 쓰면서 에러를 버림.

의도된 best-effort는 이유를 주석으로 남긴다. 예: `Emit`의 반환값(`bool`)은 리스너 유무만 알려준다. 그래서 `Renderer.Render`는 이 값을 무시한다.

## 5. MCP 도구 결과 매핑 (spec §5)

MCP 도구에는 실패를 알리는 길이 두 가지다. 섞지 않는다.

| 상황 | 돌려주는 것 | 예 |
| --- | --- | --- |
| 입력 · payload 검증 실패 | 도구 오류 결과(`IsError: true`). agent가 고쳐서 다시 부를 수 있게 원인을 구체적으로 적는다 | `ErrInvalidSurface` -> "invalid surface: payload is not valid JSON" |
| `render_ui` 성공 | 정상 결과 `{surface_id, status: created\|updated}` | |
| `request_input` 제출 | 정상 결과 `{status: "submitted", values}` | |
| `request_input` 사용자 취소 · 같은 `surface_id` 재요청 · 세션 종료 | 정상 결과 `{status: "cancelled"}` | 에러가 아니다 |
| `request_input` 시간 초과 | 정상 결과 `{status: "timeout"}` | 에러가 아니다 |
| 토큰 없음 · 틀림 | HTTP 401. 도구까지 가지 않는다 | spec §5.3 |
| 내부 오류(예상하지 못한 실패) | 도구 오류 결과. 내부 경로 · 토큰 값은 메시지에 넣지 않는다 | |

- 취소와 시간 초과는 정상 흐름이다. 도구 오류로 돌려주면 spec 위반이다.
- 도구 오류 메시지가 잘못된 payload 원인을 담는지는 MCP 통합 테스트에서 확인한다 ([`verification.md`](verification.md)).

## 6. 패닉

- 라이브러리 코드에서 `panic`하지 않는다. 프로그래머 실수(불가능한 상태)만 예외다.
- `recover()`로 패닉을 삼키지 않는다. 경계에서 복구한다면 에러로 바꿔 로그와 결과에 남긴다.
