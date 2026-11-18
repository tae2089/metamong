#!/usr/bin/env bash
# PreToolUse(Write|Edit|MultiEdit): 생성된 파일을 손으로 고치지 못하게 막는다.
# Wails 바인딩(frontend/bindings)은 `wails3 generate bindings`가 다시 만들면 손으로 고친 것이 사라진다.
# exit 2 면 쓰기가 막히고 stderr 가 Claude 에게 간다.
set -euo pipefail

if ! command -v jq >/dev/null; then
	echo "blocked: jq 가 있어야 쓰기 검사를 할 수 있다. 사람에게 설치를 부탁한다." >&2
	exit 2
fi

input=$(cat)
root=${CLAUDE_PROJECT_DIR:-$(pwd)}
file=$(jq -r '.tool_input.file_path // empty' <<<"$input") || {
	echo "blocked: 훅 입력을 해석하지 못했다." >&2
	exit 2
}
[[ -z "$file" || "$file" != "$root"/* ]] && exit 0
rel=${file#"$root"/}

if [[ "$rel" == frontend/bindings/* ]]; then
	echo "blocked: $rel -- 생성된 바인딩이다. Go 서비스를 고치고 wails3 generate bindings 로 다시 만든다" >&2
	exit 2
fi
exit 0
