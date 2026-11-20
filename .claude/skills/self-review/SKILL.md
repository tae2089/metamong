---
name: self-review
description: 메타몽의 변경을 커밋 · push · PR 전에 스스로 리뷰한다. 기계 검사(wails3 task lint · test · e2e · validate-harness)는 메인이 돌리고, 코드 판단은 맥락 없는 서브에이전트들(조용한 실패 · 에러 계약 · API 설계 · 동시성 · 테스트 · 신뢰 경계 · 프로세스 수명 · MCP 계약 · 프론트엔드)에게 변경 경로별로 맡기고, finding-refuter 가 지적을 반박해 살아남은 것만 [Bug] · [질문] · [정리] 로 보고한다. "셀프 리뷰", "리뷰해줘", "PR 올리기 전에 봐줘" 에 쓴다.
---

# self-review

변경을 **작성자 맥락 없이** 리뷰한다. 작성자(메인 에이전트)는 자기 코드를 의도대로 읽는다. 그래서 판단은 맥락 없는 서브에이전트에게 맡기고, 메인은 범위를 정하고 기계 검사를 돌리고 결과를 모으기만 한다.

리뷰 기준은 의도 문서(`docs/spec.md` 와 작업의 의도 · 이슈 문서)다. `plan.md` 같은 구현 계획은 리뷰어에게 주지 않는다. 계획을 보면 리뷰어가 계획대로인지만 확인한다.

## 1. 범위

1. 비교 기준을 정한다. 원격이 있으면 `git diff origin/main...HEAD` 와 `git diff HEAD` 를 합친다. 없으면 `git diff HEAD` 와 추적되지 않은 새 파일(`git status --porcelain`)을 합친다.
2. `_workspace/self-review/` 를 만들고 아래를 쓴다. `_workspace/` 는 git 에 올리지 않는다.
   - `diff.patch` -- 전체 diff
   - `files.txt` -- 바뀐 파일 목록
   - `intent.txt` -- 의도 문서 경로 목록. 항상 `docs/spec.md`, 작업에 의도 · 이슈 문서가 있으면 그 경로. 없으면 `docs/spec.md` 만
3. 바뀐 파일이 없으면 `없음` 한 줄로 끝낸다.

## 2. 기계 검사 (메인이 직접)

| 검사 | 명령 | 언제 | 실패하면 |
|---|---|---|---|
| lint | `wails3 task lint` | 항상 | 리뷰 전에 고친다. lint 가 잡는 것은 리뷰에 올리지 않는다 |
| 테스트 | `wails3 task test` | 코드가 바뀌면 | 고친다. 결과를 [Bug] 근거로 쓴다 |
| E2E | `wails3 task test:e2e` | `frontend/src/**` · `internal/session/**` · `internal/canvas/**` · `internal/mcpserver/**` 가 바뀌면 | 고친다 |
| 하네스 | `bash .claude/scripts/validate-harness.sh` | `.claude/**` · `AGENTS.md` · `docs/**` 가 바뀌면 | 고친다 |

- 문서 · 이름 바꾸기 · 이동처럼 동작이 바뀌지 않은 변경은 테스트 · E2E 를 건너뛰고 그렇게 적는다.
- 기계 검사가 실패한 채로 3절로 가지 않는다.
- UI 진입 경로, 요소 이름, 성공 조건이 바뀌면 `docs/feature-map.md`의 관련 항목을 확인하고 실제 동작에 맞춘다.
- 피처맵에 있는 사용자 흐름을 바꿨거나 그 흐름의 버그를 고쳤으면, 피처맵에 적힌 실행 모드와 세션 상태에서 성공 조건을 확인한다. WebKit E2E, `verify:live`, 실제 `dev`에서 각각 확인한 범위를 적고, 필요한 조건을 재현하지 못했으면 이유를 적는다.

## 3. 판단 (서브에이전트)

### 조건표

`files.txt` 와 `diff.patch` 를 보고 해당하는 에이전트를 모두 고른다.

| 에이전트 | 조건 |
|---|---|
| `silent-failure-hunter` | `.go` 가 바뀜, 또는 `frontend/src/**/*.ts` 에 `catch` · Promise 처리가 바뀜 |
| `error-contract-reviewer` | `.go` 가 바뀜 |
| `api-design-reviewer` | `.go` 가 바뀜 (`_test.go` 만 바뀐 경우 제외) |
| `concurrency-reviewer` | diff 에 `go ` · `sync.` · `chan` · `context.` · `select` · `atomic.` 이 있음 |
| `test-reviewer` | `_test.go` · `*.test.ts` · `frontend/e2e/**` 가 바뀜, 또는 동작 코드가 바뀌었는데 테스트가 바뀌지 않음 |
| `trust-boundary-reviewer` | `internal/mcpserver/**` · `internal/canvas/**` · `internal/session/**` · `main.go` 의 서비스 등록 · `frontend/src/**` 의 렌더링 코드가 바뀜 |
| `process-lifecycle-reviewer` | `internal/session/**` 가 바뀜, 또는 diff 에 `os/exec` · `creack/pty` · `OnShutdown` 이 있음 |
| `mcp-contract-reviewer` | `internal/mcpserver/**` · 세션 실행 설정(AgentLauncher) · `docs/spec.md` 가 바뀜 |
| `frontend-reviewer` | `frontend/src/**` · `frontend/index.html` 이 바뀜 |
| `general-purpose` | 항상. 아래 "나머지 축" |

### 띄우는 법

- 고른 에이전트를 **한 메시지에 모두** 띄운다 (병렬).
- 각 에이전트 파일(`.claude/agents/*.md`)에 읽을 문서 · 패턴 · 오탐 기준이 있다. 프롬프트에는 아래만 넣는다.
  - `_workspace/self-review/diff.patch` 와 `files.txt` 경로
  - `intent.txt` 의 의도 문서 경로
  - "레포는 읽기만 하고 고치지 않는다"
- 의도를 설명하는 말, 작성자의 판단, `plan.md` 는 넣지 않는다.

### 나머지 축 (`general-purpose` 프롬프트)

`general-purpose` 에는 위 경로와 함께 아래를 넣는다.

- 읽을 문서: `AGENTS.md` 가 그 변경에 대해 가리키는 `docs/` 문서. 최소 `docs/principles.md` · `docs/conventions.md`.
- 볼 축:
  - 축 1 나머지: 읽기 쉬움, 불필요한 복잡도 · 중복, `docs/conventions.md` 위반 중 lint 가 잡지 않는 것.
  - 축 2 의도 문서와 다른 동작: 의도 문서가 분명히 정한 결과(입력 · 출력 · 에러 · 경계 사례)와 코드의 결과가 다르면 [Bug]. diff 가 문서와 코드를 함께 바꿨는데 다르면 [질문]. 문서가 정하지 않은 경계 사례는 묻지 않는다.
- 보지 않을 것: "에러 계약 · API 설계 · 동시성 · 테스트 · 신뢰 경계 · 프로세스 수명 · MCP 계약 · 프론트엔드는 다른 에이전트가 본다."
- 출력 형식: 아래 [출력 형식](#출력-형식).

### 모으기

모든 결과를 `_workspace/self-review/findings.md` 에 모은다. 한 줄에 지적 하나, 줄 끝에 낸 에이전트 이름을 괄호로 붙인다. 같은 줄 · 같은 원인 지적은 하나로 합치고 에이전트 이름을 모두 적는다. `없음` 은 버린다.

## 4. 반박

`findings.md` 가 비어 있지 않으면 `finding-refuter` 를 띄운다. 프롬프트에는 `findings.md` · `diff.patch` 경로와 `intent.txt` 의 문서 경로만 준다.

- `반박됨` 은 버린다.
- `유지` · `재현됨` 은 원래 등급대로 남긴다.
- `판단 불가` 인 [Bug] 는 [질문] 으로 내린다.

## 5. 보고

### 출력 형식

```
[Bug] path/file.go:42 -- 무엇이 언제 어떻게 틀어지는지. 근거(문서 절 · 코드 줄)
[질문] path/file.go:10 -- 의도를 모르면 판단할 수 없는 것. 무엇을 확인하면 되는지
[정리] path/file.go:77 -- 동작은 맞지만 규칙 · 읽기 쉬움 기준으로 고칠 것
```

- **[Bug]** 는 재현 경로를 쓸 수 있을 때만 붙인다. 못 쓰면 [질문].
- 같은 원인은 한 줄로 묶는다. 칭찬 · 요약 · 고친 코드는 쓰지 않는다.
- 찾은 것이 없으면 `없음` 한 줄만 쓴다.

보고에는 지적 줄들과 함께 아래만 쓴다.

- 기계 검사 결과 (통과 · 실패 · 건너뜀과 이유)
- 피처맵 검증 증거 (해당할 때 기능 · 실행 모드 · 세션 상태 · 관찰한 결과 · 미확인 조건과 이유)
- 띄운 에이전트 목록
- 반박 에이전트의 집계 줄 (`지적 N · 반박됨 N · 유지 N · 재현됨 N · 판단 불가 N`)

### 다른 리뷰 도구와 등급 맞추기

영어 등급을 쓰는 도구(`/code-review` · CI 리뷰)와 견줄 때는 아래로 읽는다.

| 이 스킬 | 다른 도구 | 조건 |
|---|---|---|
| [Bug] | Bug | 반박되지 않았고(`upheld` · `reproduced`) diff 가 만든 문제 |
| [Bug] (trust-boundary-reviewer) | Security | 위와 같다 |
| [정리] | Nit | 반박되지 않았고 diff 가 만든 문제 |
| [질문] | Question | 처음부터 [질문] 이거나, 판정이 `undecidable` 이라 [Bug] 에서 내린 것 |
| 버린 지적 (diff 밖 기존 문제) | Pre-existing | `in_pr: false` |

## 6. 끝

- 이 스킬은 커밋 · push 하지 않는다. 고칠지, 커밋 · push 할지는 사람이 정한다.
- 사람이 반박 판정을 뒤집으면 그 지적은 [하네스 개선 절차](../../../docs/harness-improvement.md) 의 실패 사례다. 기록한다.
