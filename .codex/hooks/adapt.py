#!/usr/bin/env python3
"""Runs a .claude/hooks script as a Codex hook.

Usage: adapt.py <script name in .claude/hooks>

The Claude Code hooks are the source of truth. Codex sends almost the same
hook input, with three differences this adapter hides:

- Codex has no CLAUDE_PROJECT_DIR. The adapter sets it to the git top level
  of the session cwd.
- Codex edits files with apply_patch, whose tool_input.command is the patch
  text. The adapter runs the script once per file in the patch, as an "Edit"
  call with tool_input.file_path.
- Codex PreToolUse does not support permissionDecision "ask"; it fails open.
  The adapter turns "ask" into "deny" so a guarded command never slips through.
"""
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
HOOKS = REPO / ".claude" / "hooks"
PATCH_FILE = re.compile(r"^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+?)\s*$", re.M)
ASK_NOTE = " Codex cannot ask here, so the command is blocked. Ask the user to run it themselves."


def block(reason):
    print(f"blocked: {reason}", file=sys.stderr)
    sys.exit(2)


def project_root(cwd):
    r = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=cwd, capture_output=True, text=True)
    return r.stdout.strip() if r.returncode == 0 and r.stdout.strip() else str(REPO)


def inputs_for(data, cwd):
    """The hook inputs to run the script with, in Claude Code shape."""
    args = data.get("tool_input")
    if not isinstance(args, dict):
        return [data]
    cmd = args.get("command")
    if isinstance(cmd, list):
        args = {**args, "command": shlex.join(map(str, cmd))}
        data = {**data, "tool_input": args}
    if data.get("tool_name") != "apply_patch":
        return [data]
    paths = PATCH_FILE.findall(args.get("command") or "")
    return [
        {**data, "tool_name": "Edit", "tool_input": {"file_path": os.path.normpath(os.path.join(cwd, p))}}
        for p in paths
    ]


def no_ask(out):
    """Rewrites a PreToolUse "ask" decision as "deny"."""
    try:
        d = json.loads(out)
    except ValueError:
        return out
    h = d.get("hookSpecificOutput") if isinstance(d, dict) else None
    if isinstance(h, dict) and h.get("permissionDecision") == "ask":
        h["permissionDecision"] = "deny"
        h["permissionDecisionReason"] = (h.get("permissionDecisionReason") or "") + ASK_NOTE
        return json.dumps(d, ensure_ascii=False)
    return out


def main():
    if len(sys.argv) != 2 or "/" in sys.argv[1]:
        block("adapt.py takes one hook script name")
    script = HOOKS / sys.argv[1]
    if not script.is_file():
        block(f"{script} does not exist")
    try:
        data = json.load(sys.stdin)
    except ValueError:
        block("could not parse the hook input")
    cwd = data.get("cwd") or os.getcwd()
    root = project_root(cwd)
    env = {**os.environ, "CLAUDE_PROJECT_DIR": root}

    failures = []
    for inp in inputs_for(data, cwd):
        r = subprocess.run([str(script)], input=json.dumps(inp), capture_output=True, text=True, env=env, cwd=root)
        if r.returncode == 2:
            failures.append(r.stderr.strip())
            continue
        if r.returncode != 0:
            # The scripts fail closed with exit 2; any other code is a broken hook.
            failures.append(f"{script.name} exited {r.returncode}: {r.stderr.strip()}")
            continue
        out = r.stdout.strip()
        if out and data.get("hook_event_name") == "PreToolUse":
            # A decision for one file decides the whole call.
            print(no_ask(out))
            return
        if out:
            print(out)
    if failures:
        print("\n".join(failures), file=sys.stderr)
        sys.exit(2)


if __name__ == "__main__":
    main()
