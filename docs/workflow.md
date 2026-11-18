# 작업 흐름

변경 하나가 시작부터 커밋까지 거치는 순서다.

## 1. 의도 확인

- 제품 동작이 바뀌면 [`spec.md`](spec.md)의 어느 절이 근거인지 찾는다.
- spec에 없는 동작이면 코드보다 spec을 먼저 고친다. 사람의 승인을 받는다.
- 작업이 크면 의도 문서를 `_workspace/<task>/intent.md`에 적는다. 문서에는 목표, 범위, 완료 기준, 열린 질문을 담는다. `_workspace/`는 커밋하지 않는다.

## 2. spike 먼저 (spec §10)

아래 기능은 관련 spike를 끝낸 뒤 시작한다. 결과는 spec §9 표에 추가하고 체크박스를 채운다.

| 기능 | 먼저 끝낼 spike |
| --- | --- |
| 터미널(PTY → xterm.js) | PTY 출력 처리량과 묶음 주기 |
| A2UI 렌더링, `request_input` 폼 | `MessageProcessor`에 로컬 JSON 렌더링, `action` 콜백 |
| 세션 시작(`AgentLauncher`) | 대화형 모드 `--mcp-config` 동작, `--allowedTools` 권한 창 생략, `.mcp.json` 승인 창 영향 |
| `request_input` 장시간 대기 | `CLAUDE_CODE_MCP_AUTO_BACKGROUND_MS=0` 효과 |
| macOS 패키징 | wails.io 문서 확인 |

spike 코드는 버린다. 배운 것만 문서에 남긴다.

## 3. TDD 루프

1. [`verification.md`](verification.md) §1에서 동작을 증명할 가장 작은 층을 고른다.
2. 실패하는 테스트를 하나 쓴다. 기대한 이유로 실패하는지 확인한다.
3. 통과할 만큼만 구현한다.
4. 테스트가 통과한 상태에서 정리한다. 정리는 동작을 바꾸지 않는다.
5. 다음 증분으로 넘어간다.

구조 변경이 필요하면 동작 변경 전에 따로 하고, 따로 커밋한다 ([`principles.md`](principles.md) §2).

## 4. 기계 검사

```
wails3 task fmt
wails3 task verify
```

- 프론트엔드 화면 흐름이 바뀌었으면 `wails3 task test:e2e`도 돌린다.
- MCP 연결 · 세션 시작이 바뀌었으면 가능할 때 `wails3 task verify:live`를 돌린다.
- 실패하면 고친 뒤 다시 돌린다. lint 경고를 끄는 주석(`//nolint`, `eslint-disable`)은 이유를 함께 적을 때만 쓴다.

## 5. 셀프 리뷰

- `/self-review`를 실행한다 (`.claude/skills/self-review/SKILL.md`).
- 스킬은 변경 범위에 맞는 리뷰 에이전트를 고르고, `finding-refuter`로 지적을 검증한다.
- `[Bug]`는 모두 고치고 4단계부터 다시 한다. `[질문]`은 사람에게 묻는다. `[정리]`는 판단해서 처리한다.

## 6. 커밋

- Conventional Commits, 영어 ([`conventions.md`](conventions.md) §4).
- 구조 변경 커밋과 동작 변경 커밋을 나눈다.
- push와 PR은 사람이 요청할 때만 한다.

## 7. 실수에서 배우기

- 리뷰가 버그를 놓쳤거나 틀린 지적을 냈으면 [`harness-improvement.md`](harness-improvement.md)를 따른다.
- AI가 반복한 실수는 [`ai-mistakes.md`](ai-mistakes.md)에 추가한다.
