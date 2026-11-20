#!/usr/bin/env python3
"""Writes .codex/agents/<name>.toml from each .claude/agents/<name>.md.

The Claude agent files are the source of truth. Run this after changing them.
With --check it only reports files that are missing, stale or extra, and
exits 1 if there are any (validate-harness.sh runs it this way).
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / ".claude" / "agents"
DST = ROOT / ".codex" / "agents"


def parse(path):
    text = path.read_text()
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.S)
    if not m:
        raise SystemExit(f"{path}: missing frontmatter")
    fields = dict(re.findall(r"^([a-z-]+):\s*(.*)$", m.group(1), re.M))
    return fields["name"].strip(), fields["description"].strip(), m.group(2).strip()


def basic(s):
    """A TOML basic string."""
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def multiline(s):
    """A TOML multi-line basic string that keeps s exactly."""
    return '"""\n' + s.replace("\\", "\\\\").replace('"""', '""\\"') + '\n"""'


def render(src):
    name, desc, body = parse(src)
    rel = src.relative_to(ROOT)
    return (
        f"# Generated from {rel} by .claude/scripts/gen-codex-agents.py. Do not edit.\n"
        f"name = {basic(name)}\n"
        f"description = {basic(desc)}\n"
        f"developer_instructions = {multiline(body)}\n"
    )


def main():
    check = sys.argv[1:] == ["--check"]
    want = {f"{p.stem}.toml": render(p) for p in sorted(SRC.glob("*.md"))}
    have = {p.name for p in DST.glob("*.toml")} if DST.exists() else set()
    problems = []
    for name, text in want.items():
        dst = DST / name
        if dst.exists() and dst.read_text() == text:
            continue
        if check:
            problems.append(f".codex/agents/{name} is {'stale' if dst.exists() else 'missing'}")
        else:
            DST.mkdir(parents=True, exist_ok=True)
            dst.write_text(text)
    for name in sorted(have - want.keys()):
        if check:
            problems.append(f".codex/agents/{name} has no .claude/agents source")
        else:
            (DST / name).unlink()
    if problems:
        print("\n".join(problems))
        print("run: python3 .claude/scripts/gen-codex-agents.py")
        sys.exit(1)


if __name__ == "__main__":
    main()
