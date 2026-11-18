#!/usr/bin/env bash
# Checks that the harness (.claude/, AGENTS.md, docs/) is wired together:
#   - agent and skill frontmatter is complete and names match file names
#   - agents named in the self-review skill exist
#   - hooks named in settings.json exist and are executable
#   - relative markdown links and backticked repo paths in docs resolve
# Run by `wails3 task harness:validate` and `wails3 task verify`.
set -euo pipefail
cd "$(dirname "$0")/../.."
exec python3 - <<'PY'
import json, os, re, sys
from pathlib import Path

errors = []
root = Path(".")

def frontmatter(path):
    text = path.read_text()
    if not text.startswith("---\n"):
        return None
    end = text.find("\n---", 4)
    if end == -1:
        return None
    fields = {}
    for line in text[4:end].splitlines():
        m = re.match(r"^([a-z-]+):\s*(.*)$", line)
        if m:
            fields[m.group(1)] = m.group(2).strip()
    return fields

agents = sorted((root / ".claude/agents").glob("*.md"))
agent_names = set()
for a in agents:
    fm = frontmatter(a)
    if fm is None:
        errors.append(f"{a}: missing frontmatter")
        continue
    for key in ("name", "description", "tools", "model"):
        if not fm.get(key):
            errors.append(f"{a}: frontmatter missing {key}")
    if fm.get("name") and fm["name"] != a.stem:
        errors.append(f"{a}: name {fm['name']!r} does not match file name")
    if ": " in fm.get("description", ""):
        errors.append(f"{a}: description contains ': ' which breaks YAML")
    agent_names.add(a.stem)

for s in sorted((root / ".claude/skills").glob("*/SKILL.md")):
    fm = frontmatter(s)
    if fm is None:
        errors.append(f"{s}: missing frontmatter")
        continue
    for key in ("name", "description"):
        if not fm.get(key):
            errors.append(f"{s}: frontmatter missing {key}")
    if fm.get("name") and fm["name"] != s.parent.name:
        errors.append(f"{s}: name {fm['name']!r} does not match directory")

review = root / ".claude/skills/self-review/SKILL.md"
if review.exists():
    for name in set(re.findall(r"`([a-z]+(?:-[a-z]+)*-(?:reviewer|hunter|refuter))`", review.read_text())):
        if name not in agent_names:
            errors.append(f"{review}: agent {name!r} has no .claude/agents/{name}.md")
    for name in agent_names:
        if f"`{name}`" not in review.read_text():
            errors.append(f"{review}: agent {name!r} is never routed")

settings = json.loads((root / ".claude/settings.json").read_text())
for event, groups in settings.get("hooks", {}).items():
    for g in groups:
        for h in g.get("hooks", []):
            for path in re.findall(r"\.claude/hooks/[\w.-]+", h.get("command", "")):
                p = root / path
                if not p.exists():
                    errors.append(f"settings.json {event}: {path} does not exist")
                elif not os.access(p, os.X_OK):
                    errors.append(f"settings.json {event}: {path} is not executable")

docs = [root / "AGENTS.md", *sorted((root / "docs").glob("*.md")), *sorted((root / ".claude").rglob("*.md"))]
link = re.compile(r"\]\(([^)#\s]+)(?:#[^)]*)?\)")
tick = re.compile(r"`((?:docs|internal|frontend|\.claude)/[\w./-]+\.(?:md|go|ts|sh|json|yml))`")
for d in docs:
    text = d.read_text()
    for target in link.findall(text):
        if re.match(r"^[a-z]+://", target):
            continue
        if not (d.parent / target).exists():
            errors.append(f"{d}: broken link {target}")
    for target in tick.findall(text):
        if "*" in target or "<" in target:
            continue
        if not (root / target).exists() and not re.search(r"예정|planned", text[max(0, text.find(target) - 200): text.find(target) + 200]):
            errors.append(f"{d}: path `{target}` does not exist (mark it 예정 if planned)")

if errors:
    print("validate-harness: FAIL")
    for e in errors:
        print(f"- {e}")
    sys.exit(1)
print(f"validate-harness: OK ({len(agents)} agents, {len(docs)} docs)")
PY
