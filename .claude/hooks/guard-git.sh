#!/usr/bin/env bash
# PreToolUse(Bash): 되돌리기 어려운 git 동작을 거른다. gh pr merge 와 main 에서의 merge · rebase 는 막고,
# git push 는 사람에게 묻는다. 판정은 guard_git.py 가 한다. python3 가 없거나 판정이 깨지면 열지 않고 닫는다.
set -uo pipefail

if ! command -v python3 >/dev/null; then
	echo "blocked: python3 가 있어야 git 명령 검사를 할 수 있다. 사람에게 설치를 부탁한다." >&2
	exit 2
fi

verdict=$(ROOT="${CLAUDE_PROJECT_DIR:-$(pwd)}" python3 "$(dirname "$0")/guard_git.py" 2>&1)
status=$?
if [[ $status -ne 0 ]]; then
	echo "blocked: git 명령 검사가 실패했다 -- $(tail -1 <<<"$verdict")" >&2
	exit 2
fi

case "$verdict" in
OK) exit 0 ;;
'{'*) printf '%s\n' "$verdict" ;;
*)
	echo "blocked: 알 수 없는 판정 -- $verdict" >&2
	exit 2
	;;
esac
