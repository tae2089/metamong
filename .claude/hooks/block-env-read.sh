#!/usr/bin/env bash
# PreToolUse(모든 도구): .env 계열 · 로컬 설정 · 키 파일(.env.example 제외)에 Claude 가 접근하지 못하게 막는다.
# settings.json 의 permissions.deny 가 Read/Edit/Write 를 먼저 막고, 이 훅은 Bash 와 그 밖의 도구까지 본다.
# 판정은 secret_scan.py 가 한다. 비밀값을 지키는 훅이므로 jq · python3 가 없거나 판정이 깨지면 열지 않고 닫는다.
set -uo pipefail

if ! command -v jq >/dev/null || ! command -v python3 >/dev/null; then
	echo "blocked: jq 와 python3 가 있어야 비밀 파일 접근 검사를 할 수 있다. 사람에게 설치를 부탁한다." >&2
	exit 2
fi

deny() {
	jq -n --arg r "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: $r}}'
	exit 0
}

verdict=$(ROOT="${CLAUDE_PROJECT_DIR:-$(pwd)}" python3 "$(dirname "$0")/secret_scan.py" 2>&1)
status=$?
if [[ $status -ne 0 ]]; then
	echo "blocked: 비밀 파일 접근 검사가 실패했다 -- $(tail -1 <<<"$verdict")" >&2
	exit 2
fi

case "$verdict" in
OK) exit 0 ;;
FILE:* | GLOB:*) deny "Local env/config/key files hold secrets (${verdict#*:}). Ask the user to run the command with ! instead." ;;
ENV_VAR:* | ENV_DUMP:*) deny "Printing secret-looking environment variables is blocked (${verdict#*:}). Check presence with [ -n \"\$VAR\" ] instead of printing the value." ;;
*)
	echo "blocked: 알 수 없는 판정 -- $verdict" >&2
	exit 2
	;;
esac
