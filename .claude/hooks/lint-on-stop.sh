#!/usr/bin/env bash
# Stop: 턴이 끝날 때 `wails3 task lint` 를 돌린다. 테스트는 느려서 넣지 않는다 -- verify 와 CI 가 돌린다.
# 마지막으로 통과한 작업 트리와 지금이 같으면 건너뛴다. 실패는 기록하지 않으므로 고칠 때까지 계속 돈다.
set -uo pipefail

input=$(cat)
# 이미 한 번 막혀서 다시 멈추려는 중이면 통과시킨다. 고칠 수 없는 위반에서 무한히 돌지 않게 한다.
[[ $(jq -r '.stop_hook_active // false' <<<"$input") == true ]] && exit 0

cd "${CLAUDE_PROJECT_DIR:-$(pwd)}" || exit 2

# 추적 · 미추적 파일을 모두 담은 트리 해시. 임시 인덱스를 써서 실제 인덱스는 건드리지 않는다.
tree_hash() {
	local index
	index=$(mktemp) || return 1
	cp "$(git rev-parse --git-path index)" "$index" 2>/dev/null || rm -f "$index"
	GIT_INDEX_FILE=$index git add -A >/dev/null 2>&1 &&
		GIT_INDEX_FILE=$index git write-tree 2>/dev/null
	local rc=$?
	rm -f "$index"
	return $rc
}

stamp=$(git rev-parse --git-path claude-stop-check 2>/dev/null)
tree=$(tree_hash) || tree=""
if [[ -n $tree && -n $stamp && -f $stamp && $(<"$stamp") == "$tree" ]]; then
	exit 0
fi

out=$(wails3 task lint 2>&1)
if [[ $? -ne 0 ]]; then
	printf 'wails3 task lint failed:\n%s\n' "$(tail -40 <<<"$out")" >&2
	exit 2
fi
[[ -n $tree && -n $stamp ]] && printf '%s\n' "$tree" >"$stamp"
exit 0
