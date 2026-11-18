#!/usr/bin/env bash
# PostToolUse(Write|Edit|MultiEdit): 고친 파일 하나만 빠르게 본다.
#   .go            -> golangci-lint fmt + 그 패키지 go vet
#   frontend .ts   -> prettier --write + eslint (그 파일만)
# 레포 전체 lint 는 느려서 Stop 훅(lint-on-stop.sh)이 맡는다.
# exit 2 면 stderr 가 Claude 에게 간다. 쓰기는 이미 끝났으므로 Claude 가 고친다.
set -uo pipefail

input=$(cat)
root=${CLAUDE_PROJECT_DIR:-$(pwd)}
file=$(jq -r '.tool_input.file_path // empty' <<<"$input")
[[ "$file" != "$root"/* || ! -f "$file" ]] && exit 0
rel=${file#"$root"/}
cd "$root" || exit 0

case "$rel" in
build/* | frontend/node_modules/* | frontend/bindings/*) exit 0 ;;
*.go)
	golangci-lint fmt "$file" >/dev/null 2>&1
	out=$(go vet "./$(dirname "$rel")" 2>&1) || {
		printf '%s\n' "$out" >&2
		exit 2
	}
	;;
frontend/*.ts)
	[[ -d frontend/node_modules ]] || exit 0
	f=${rel#frontend/}
	out=$(cd frontend && npx --no-install prettier --write "$f" >/dev/null && npx --no-install eslint "$f" 2>&1) || {
		printf '%s\n' "$out" >&2
		exit 2
	}
	;;
esac
exit 0
