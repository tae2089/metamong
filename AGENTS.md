# AGENTS.md

메타몽은 AI agent(Claude Code)가 사용자와 대화하며 MCP 도구로 A2UI 화면과 Vega-Lite 차트를 실시간으로 그리는 macOS 데스크톱 앱이다. 코딩 도구가 아니다. Go + Wails v3 + Lit로 만든다.

- 제품 동작의 기준은 [`docs/spec.md`](docs/spec.md)다. 코드와 spec이 다르면 코드를 고치거나 spec을 먼저 바꾼다. 둘을 몰래 어긋나게 두지 않는다.
- 이 파일은 목차다. 규칙 본문은 `docs/`에 있다. 작업에 맞는 문서만 읽는다.

## 작업별로 읽을 문서

| 작업 | 먼저 읽을 문서 |
| --- | --- |
| 모든 작업 | [`docs/principles.md`](docs/principles.md), [`docs/workflow.md`](docs/workflow.md) |
| Go 코드 작성 · 수정 | [`docs/conventions.md`](docs/conventions.md), [`docs/errors.md`](docs/errors.md), [`docs/architecture.md`](docs/architecture.md) |
| 패키지 추가 · 경계 변경 | [`docs/architecture.md`](docs/architecture.md) |
| 고루틴 · mutex · PTY · 프로세스 수명 | [`docs/concurrency.md`](docs/concurrency.md) |
| MCP 서버 · 도구(`render_ui`, `request_input`) | [`docs/spec.md`](docs/spec.md) §4–5, [`docs/errors.md`](docs/errors.md), [`docs/security.md`](docs/security.md) |
| Wails 바인딩 서비스 · 이벤트 | [`docs/architecture.md`](docs/architecture.md) §신뢰 경계, [`docs/security.md`](docs/security.md) |
| 프론트엔드(Lit, A2UI, xterm.js, vega-embed) | [`docs/frontend.md`](docs/frontend.md), [`docs/security.md`](docs/security.md) |
| 테스트 작성 · 검증 범위 결정 | [`docs/verification.md`](docs/verification.md) |
| 화면 사용 경로 · UI 동작 재현 | [`docs/feature-map.md`](docs/feature-map.md) |
| 토큰 · 비밀값 · payload 처리 | [`docs/security.md`](docs/security.md) |
| 리뷰 지적이 틀렸거나 놓쳤을 때 | [`docs/harness-improvement.md`](docs/harness-improvement.md) |
| AI가 자주 하는 실수 확인 | [`docs/ai-mistakes.md`](docs/ai-mistakes.md) |

## 명령

`task` CLI는 설치되어 있지 않다. 진입점은 `wails3 task`다.

| 명령 | 하는 일 |
| --- | --- |
| `wails3 task dev` | 개발 모드 실행 |
| `wails3 task lint` | `lint:go`(golangci-lint) + `lint:fe`(ESLint, Prettier 검사) |
| `wails3 task fmt` | Go(gofumpt, goimports)와 프론트엔드(Prettier) 포매팅 |
| `wails3 task test` | `test:go`(`go test -race . ./internal/...`) + `test:fe`(Vitest) |
| `wails3 task test:e2e` | Playwright E2E. 가짜 Wails 런타임으로 프론트엔드를 띄운다 |
| `wails3 task verify` | lint + test + `.claude/scripts/validate-harness.sh` |
| `wails3 task verify:live` | 선택. 실제 `claude`를 띄워 MCP 연결을 확인한다 |

## 완료 기준

커밋 전에 아래를 모두 통과한다.

1. 동작 변경에는 실패를 먼저 확인한 테스트가 있다 ([`docs/principles.md`](docs/principles.md)).
2. `wails3 task verify`가 통과한다. 프론트엔드 화면 흐름이 바뀌었으면 `wails3 task test:e2e`도 통과한다.
3. `/self-review`(`.claude/skills/self-review/SKILL.md`)를 돌리고 `[Bug]`를 모두 처리했다.
4. 구조 변경과 동작 변경이 한 커밋에 섞이지 않았다.

## 하네스

- 리뷰 에이전트: `.claude/agents/`. 각 에이전트는 한 관점만 보고 보고만 한다. 고치지 않는다.
- 지적 반박: `.claude/agents/finding-refuter.md`.
- 하네스 자체 검사: `bash .claude/scripts/validate-harness.sh`.
- 훅(`.claude/settings.json`):
  - `block-env-read.sh`, `secret_scan.py`: 비밀값 파일 접근과 비밀값 출력을 막는다.
  - `guard-write.sh`: 생성된 바인딩(`frontend/bindings/`)을 손으로 고치지 못하게 막는다.
  - `guard-git.sh`: 위험한 git 명령을 막거나 사람에게 묻는다.
  - `check-edit.sh`: 고친 `.go`는 포매팅과 `go vet`, 고친 프론트엔드 `.ts`는 Prettier와 ESLint를 돌린다.
  - `lint-on-stop.sh`: 턴이 끝날 때 `wails3 task lint`를 돌린다. 트리가 그대로면 건너뛴다.
  - `session-start.sh`: 필요한 도구와 `node_modules`가 없으면 알린다.
- 훅이 막으면 우회하지 않는다. 오탐이면 사람에게 이유를 설명한다.

## Codex

Codex CLI도 같은 하네스를 쓴다. 원본은 `.claude/`이고 Codex 쪽은 그것을 가리키기만 한다.

- 훅: `.codex/hooks.json`이 `.codex/hooks/adapt.py`를 거쳐 `.claude/hooks/`의 같은 스크립트를 부른다. 어댑터는 `apply_patch`를 파일별 `Edit`로 바꾸고, Codex가 지원하지 않는 `ask`(예: `git push`)를 `deny`로 바꾼다. push는 사람이 직접 한다.
- 처음 쓸 때: Codex에서 이 프로젝트를 trust하고 `/hooks`에서 훅을 하나씩 승인한다. 승인 전에는 훅이 돌지 않는다.
- 리뷰 에이전트: `.codex/agents/*.toml`은 `.claude/agents/*.md`에서 만든다. 에이전트를 고치면 `python3 .claude/scripts/gen-codex-agents.py`를 돌린다. 손으로 고치지 않는다.
- 스킬: `.agents/skills/self-review`는 `.claude/skills/self-review`의 심볼릭 링크다. `$self-review`로 부른다.
- `.claude/settings.json`의 `permissions.deny`는 Codex에 대응하는 것이 없다. 비밀값 파일 접근은 `block-env-read.sh` 훅이 막는다.
