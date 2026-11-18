#!/usr/bin/env bash
# SessionStart: 훅과 `wails3 task` 가 기대는 도구가 있는지 본다. 모두 있으면 아무것도 찍지 않는다.
# stdout 은 Claude 의 컨텍스트에 들어간다. 빠진 것이 있으면 Claude 가 작업 전에 사람에게 알린다.
set -uo pipefail

cd "${CLAUDE_PROJECT_DIR:-$(pwd)}" || exit 0
warns=()

for tool in jq python3 go golangci-lint node npm wails3; do
	command -v "$tool" >/dev/null || warns+=("$tool 이 PATH 에 없다")
done

# go.mod 는 go 1.26 이상을 요구한다(Wails v3). GOTOOLCHAIN=local 이고 로컬 go 가 낮으면 빌드가 깨진다.
need=$(sed -n 's/^go \([0-9.]*\)$/\1/p' go.mod)
if command -v go >/dev/null && [[ -n "$need" ]]; then
	local_go=$(GOTOOLCHAIN=local go env GOVERSION 2>/dev/null)
	local_go=${local_go#go}
	if [[ "$(printf '%s\n%s\n' "$need" "$local_go" | sort -V | head -1)" != "$need" && "$(go env GOTOOLCHAIN 2>/dev/null)" == local* ]]; then
		warns+=("로컬 go $local_go 가 go.mod 의 $need 보다 낮고 GOTOOLCHAIN=local 이라 빌드가 깨진다")
	fi
fi

[[ -d frontend/node_modules ]] || warns+=("frontend/node_modules 가 없다. npm --prefix frontend install 이 필요하다")

[[ ${#warns[@]} -eq 0 ]] && exit 0
echo "metamong 개발 도구 점검 (.claude/hooks/session-start.sh):"
printf -- '- %s\n' "${warns[@]}"
echo "작업 전에 사람에게 위 항목을 알리고 설치를 부탁한다. 훅 일부가 막힐 수 있다."
exit 0
