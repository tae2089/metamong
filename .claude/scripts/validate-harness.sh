#!/usr/bin/env bash
# Checks that the harness (.claude/, AGENTS.md, docs/) is wired together:
#   - agent and skill frontmatter is complete and names match file names
#   - agents named in the self-review skill exist
#   - hooks named in settings.json exist and are executable
#   - the Codex mirror (.codex/hooks.json, .codex/agents, .agents/skills) is in sync
#   - relative markdown links, heading anchors, and backticked repo paths resolve
# Run by `wails3 task harness:validate` and `wails3 task verify`.
set -euo pipefail
cd "$(dirname "$0")/../.."
exec python3 - <<'PY'
import json, os, re, subprocess, sys
from collections import Counter
from functools import cache
from pathlib import Path
from urllib.parse import unquote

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
claude_hooks = Counter()
for event, groups in settings.get("hooks", {}).items():
    for g in groups:
        for h in g.get("hooks", []):
            for path in re.findall(r"\.claude/hooks/[\w.-]+", h.get("command", "")):
                p = root / path
                claude_hooks[event, p.name] += 1
                if not p.exists():
                    errors.append(f"settings.json {event}: {path} does not exist")
                elif not os.access(p, os.X_OK):
                    errors.append(f"settings.json {event}: {path} is not executable")

codex = json.loads((root / ".codex/hooks.json").read_text())
codex_hooks = Counter()
for event, groups in codex.get("hooks", {}).items():
    for g in groups:
        for h in g.get("hooks", []):
            for name in re.findall(r"adapt\.py\" ([\w.-]+)", h.get("command", "")):
                p = root / ".claude/hooks" / name
                codex_hooks[event, name] += 1
                if not p.exists():
                    errors.append(f".codex/hooks.json {event}: .claude/hooks/{name} does not exist")
                elif not os.access(p, os.X_OK):
                    errors.append(f".codex/hooks.json {event}: .claude/hooks/{name} is not executable")
for event, name in sorted(claude_hooks - codex_hooks):
    errors.append(f".codex/hooks.json {event}: missing mirror of {name}")
for event, name in sorted(codex_hooks - claude_hooks):
    errors.append(f".codex/hooks.json {event}: unexpected mirror of {name}")

if not os.access(root / ".codex/hooks/adapt.py", os.X_OK):
    errors.append(".codex/hooks/adapt.py is missing or not executable")
gen = subprocess.run([sys.executable, ".claude/scripts/gen-codex-agents.py", "--check"], capture_output=True, text=True)
if gen.returncode != 0:
    errors.append(f"gen-codex-agents.py --check failed ({gen.returncode})")
    errors.extend(line for stream in (gen.stdout, gen.stderr) for line in stream.splitlines() if line)
if not (root / ".agents/skills/self-review/SKILL.md").exists():
    errors.append(".agents/skills/self-review does not resolve to the self-review skill")

docs = [root / "AGENTS.md", *sorted((root / "docs").glob("*.md")), *sorted((root / ".claude").rglob("*.md"))]
link = re.compile(r"\]\(([^)#\s]*)(?:#([^)]*))?\)")
tick = re.compile(r"`((?:docs|internal|frontend|\.claude)/[\w./-]+\.(?:md|go|ts|sh|json|yml))`")

@cache
def heading_anchors(path):
    anchors = set()
    suffix = Counter()
    fence = ""
    for line in path.read_text().splitlines():
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", line)
        if fence:
            if marker and marker[1].startswith(fence) and not marker[2].strip():
                fence = ""
            continue
        if marker:
            fence = marker[1]
            continue
        heading = re.match(r"^ {0,3}#{1,6}[ \t]+(.+)$", line)
        if not heading:
            continue
        title = re.sub(r"[ \t]+#+[ \t]*$", "", heading[1]).strip().lower()
        slug = re.sub(r"[^\w -]", "", title).replace(" ", "-")
        anchor = slug
        while anchor in anchors:
            suffix[slug] += 1
            anchor = f"{slug}-{suffix[slug]}"
        anchors.add(anchor)
    return anchors

for d in docs:
    text = d.read_text()
    for target, fragment in link.findall(text):
        if re.match(r"^[a-z]+://", target):
            continue
        path = d.parent / unquote(target) if target else d
        if not path.exists():
            errors.append(f"{d}: broken link {target}")
        elif fragment and path.suffix == ".md" and unquote(fragment) not in heading_anchors(path.resolve()):
            errors.append(f"{d}: broken heading anchor {target}#{fragment}")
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
