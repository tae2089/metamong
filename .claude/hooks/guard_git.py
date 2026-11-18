"""guard-git.sh 의 판정. stdin 의 PreToolUse(Bash) JSON 을 읽고 결정 JSON 또는 OK 한 줄을 찍는다.

막는 것: gh pr merge, MAINLINE(main) 에서의 git merge · rebase. 묻는 것: git push (force · 삭제 · MAINLINE 은 경고를 붙인다).
명령을 셸 토큰으로 나눠 ; && | 로 이어진 명령도 하나씩 본다. 변수로 감춘 명령은 못 잡는다 -- 실수를 막는 장치다.
"""

import json
import os
import re
import shlex
import subprocess
import sys

ROOT = os.environ.get("ROOT") or os.getcwd()
# 클론한 서비스가 dev 같은 통합 브랜치를 두면 여기에 더한다.
MAINLINE = {"main"}
OPERATOR = set(";&|()")
# 값을 하나 더 받는 git 전역 옵션. 이 다음 토큰은 하위 명령이 아니다.
GIT_VALUE_OPTS = {"-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"}


def tokenize(cmd):
    try:
        lexer = shlex.shlex(cmd, posix=True, punctuation_chars=";&|()<>")
        lexer.whitespace_split = True
        lexer.commenters = ""
        return list(lexer)
    except ValueError:
        return cmd.split()


def commands(cmd):
    words = []
    for tok in tokenize(cmd) + [";"]:
        if tok and set(tok) <= OPERATOR:
            while words and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]):
                words = words[1:]
            if words:
                yield words
            words = []
        else:
            words.append(tok)


def current_branch(cwd):
    try:
        out = subprocess.run(["git", "-C", cwd, "rev-parse", "--abbrev-ref", "HEAD"],
                             capture_output=True, text=True, timeout=5)
        return out.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def git_subcommand(words):
    # git [-C dir] [-c k=v] <sub> args... 에서 하위 명령과 인자, 작업 디렉터리를 뽑는다.
    cwd, i = ROOT, 1
    while i < len(words) and words[i].startswith("-"):
        if words[i] in GIT_VALUE_OPTS and i + 1 < len(words):
            if words[i] == "-C":
                cwd = os.path.join(cwd, words[i + 1])
            i += 2
        else:
            i += 1
    if i >= len(words):
        return None, [], cwd
    return words[i], words[i + 1:], cwd


def check_push(args, cwd):
    warns = []
    if any(a in ("-f", "--force") or a.startswith("--force-with-lease") or a.startswith("+") for a in args):
        warns.append("force push 다 -- 원격 이력을 덮어쓴다")
    if "--delete" in args or "-d" in args or any(a.startswith(":") and len(a) > 1 for a in args):
        warns.append("원격 브랜치를 지운다")
    refs = [a for a in args if not a.startswith("-")][1:]
    targets = {r.lstrip("+").rsplit(":", 1)[-1].removeprefix("refs/heads/") for r in refs}
    if not refs:
        targets = {current_branch(cwd)}
    hit = sorted(targets & MAINLINE)
    if hit:
        warns.append("%s 에 직접 올린다 -- 보통은 작업 브랜치에서 PR 을 연다" % ", ".join(hit))
    reason = "git push 전에 사람이 확인한다. 아직이면 /self-review 로 변경을 먼저 본다."
    if warns:
        reason = "주의: " + " · ".join(warns) + ". " + reason
    return "ask", reason


def check(words):
    head = words[0].rsplit("/", 1)[-1]
    if head == "gh" and words[1:3] == ["pr", "merge"]:
        return "deny", "gh pr merge 는 Claude 가 하지 않는다. 리뷰와 머지는 사람이 GitHub 에서 한다."
    if head != "git":
        return None
    sub, args, cwd = git_subcommand(words)
    if sub == "push":
        return check_push(args, cwd)
    if sub in ("merge", "rebase") and not any(a in ("--abort", "--continue", "--skip", "--quit") for a in args):
        branch = current_branch(cwd)
        if branch in MAINLINE:
            return "deny", "%s 브랜치에서 git %s 를 하지 않는다. 작업 브랜치를 만들고 PR 로 합친다." % (branch, sub)
    return None


def main():
    data = json.load(sys.stdin)
    if data.get("tool_name") != "Bash":
        print("OK")
        return
    verdicts = [v for v in map(check, commands((data.get("tool_input") or {}).get("command") or "")) if v]
    if not verdicts:
        print("OK")
        return
    # deny 가 하나라도 있으면 deny, 아니면 ask. 근거는 모두 붙인다.
    decision = "deny" if any(d == "deny" for d, _ in verdicts) else "ask"
    reason = " / ".join(r for d, r in verdicts if d == decision)
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse",
                                             "permissionDecision": decision,
                                             "permissionDecisionReason": reason}}, ensure_ascii=False))


if __name__ == "__main__":
    main()
