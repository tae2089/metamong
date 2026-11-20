# 코드 컨벤션

기계가 잡는 규칙은 lint에 맡긴다. 이 문서는 lint가 잡지 못하는 것과 lint 설정의 이유를 적는다.

## 1. 언어

- 코드, 주석, 커밋 메시지, 식별자: 영어.
- `docs/` 문서와 리뷰 보고: 한국어.

## 2. Go

### 포매팅과 lint

- 포매팅: `gofumpt` + `goimports`. `wails3 task fmt`로 적용한다.
- lint: `wails3 task lint:go` (golangci-lint, 설정은 `.golangci.yml`). lint가 잡는 것은 리뷰에 올리지 않는다.

### 주석

- 내보낸 이름에는 doc 주석을 단다. 이름으로 시작하는 완전한 문장으로 쓴다.
- 함수 안 주석은 **왜**를 설명할 때만 쓴다. 코드가 무엇을 하는지 반복하지 않는다.
- 패키지에 지켜야 할 불변식이 있으면 패키지 주석에 적는다. 예: `internal/canvas`의 "Service에 상태 변경 메서드를 추가하지 않는다".

### 에러

자세한 규칙은 [`errors.md`](errors.md)를 따른다.

- 감쌀 때 형식은 `fmt.Errorf("verb noun: %w", err)`다. 예: `"render surface: %w"`.
- 메시지는 소문자로 시작하고 마침표를 붙이지 않는다.

### 구조체와 동시성

- mutex는 보호하는 필드 바로 위에 둔다.
- 외부로 돌려주는 슬라이스 · `json.RawMessage`는 복사본이다. 예: `Store.List`는 `slices.Clone`으로 payload를 복사한다.

### 테스트

- 외부 테스트 패키지(`package foo_test`)를 쓴다. 공개 API로만 검사한다.
  - 예외: 공개 경로로는 재현이 어렵거나 느린 비공개 로직(예: hook 본문 파싱, PTY 붙여넣기 순서)은 내부 테스트 패키지(`package foo`)로 짧게 검사해도 된다. 그 경우에도 비공개 함수의 입력과 결과만 보고, 필드 · 호출 순서는 단언하지 않는다.
- 테스트 이름: `Test<Type>_<Method>_<Behavior>`. 예: `TestStore_Upsert_SameIDUpdatesInPlace`.
- 입력만 다른 경우는 테이블 테스트로 묶고 `t.Run(tt.name, ...)`을 쓴다.
- 테스트 헬퍼는 첫 줄에 `t.Helper()`를 호출한다.
- 실패 메시지 형식: `Func() got = %v, want %v`.
- 가짜 구현(fake)은 테스트 파일 안에 둔다. 목 생성 도구는 쓰지 않는다.
- 동시성 테스트는 `sync.WaitGroup.Go`를 쓴다. 모든 Go 테스트는 `-race`로 돈다.

## 3. TypeScript / Lit

### 포매팅과 lint

- Prettier가 포매팅을 맡는다. ESLint(flat config) + `eslint-plugin-lit`가 규칙을 맡는다.
- `wails3 task lint:fe`로 검사하고, `wails3 task fmt`로 적용한다.

### 파일과 이름

- 컴포넌트 하나에 파일 하나를 둔다. 파일 이름은 kebab-case이고 요소 이름과 같다. 예: `metamong-canvas.ts`.
- 커스텀 요소 이름은 `metamong-` 접두사로 시작한다.
- 클래스 이름은 PascalCase다. 예: `MetamongCanvas`.
- Wails 이벤트 이름은 Go 상수와 같은 문자열을 쓴다. 예: `surface:changed` = `canvas.EventSurfaceChanged`.

### 렌더링

- agent가 보낸 데이터를 `innerHTML`, `unsafeHTML`, `unsafeSVG`, `document.write`로 넣지 않는다.
- agent payload는 A2UI 렌더러나 vega-embed로만 그린다 ([`security.md`](security.md) §4).
- `any`를 쓰지 않는다. 외부 JSON은 `unknown`으로 받아 좁힌다.

## 4. 커밋 메시지

- Conventional Commits, 영어. `feat:`, `fix:`, `refactor:`, `test:`, `docs:`, `chore:`, `build:`.
- 구조 변경은 `refactor:`, 동작 변경은 `feat:`/`fix:`로 나눈다 ([`principles.md`](principles.md) §2).
- 제목은 명령형, 72자 이하, 마침표를 붙이지 않는다.

## 5. 생성 파일

- Wails 바인딩 생성물(`frontend/bindings/`)과 `frontend/dist/`는 직접 수정하지 않는다.
