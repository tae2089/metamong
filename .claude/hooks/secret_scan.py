"""block-env-read.sh 의 판정. stdin 의 PreToolUse JSON 을 읽고 OK 또는 <종류>:<근거> 한 줄을 찍는다.

Bash 는 문자열이 아니라 셸 토큰으로 본다 -- 따옴표 이어 붙이기(.en""v), 글롭(.e*), bash -c · python -c 본문,
$() 안까지 같은 규칙으로 잡는다. 못 잡는 것: $'\\x2e' 같은 이스케이프, 변수에 나눠 담은 경로, 경로를 쓰지 않는
재귀 검색(grep -r .). 실수를 막는 장치이지 경계가 아니다.
"""

import glob
import json
import os
import re
import shlex
import sys

ROOT = os.environ.get("ROOT") or os.getcwd()

# .gitignore 의 비밀 파일 줄과 맞춘다. 경로의 마지막 조각 하나에 건다.
SECRET_NAME = re.compile(
    r"^(?:\.env(?:\..+)?"
    r"|.+\.local\.ya?ml"
    r"|.*-credentials\.json|.*service-account.*\.json"
    r"|.+\.(?:pem|key)"
    r"|id_(?:rsa|dsa|ecdsa|ed25519)(?:[._].*)?)$"
)
SAFE_NAME = {".env.example"}

# 토큰 경계를 모를 때(인터프리터 본문, 주석 속) 쓰는 안전망. 앞뒤가 이름 글자가 아니어야 한다.
SECRET_RAW = re.compile(
    r"(?<![A-Za-z0-9_\-])"
    r"(?:\.env(?:\.(?!example(?![A-Za-z0-9_.\-]))[A-Za-z0-9_.\-]+)?"
    r"|[A-Za-z0-9_\-]+(?:\.[A-Za-z0-9_\-]+)*\.local\.ya?ml"
    r"|[A-Za-z0-9_.\-]+-credentials\.json"
    r"|[A-Za-z0-9_\-]+\.(?:pem|key))"
    r"(?![A-Za-z0-9_.\-])"
)
SECRET_VAR = r"[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|_KEY)[A-Z0-9_]*"
GLOB_META = re.compile(r"[*?\[]")
OPERATOR = set(";&|()")
CODE_FLAGS = {"-c", "-lc", "-ic", "-e", "--eval", "-r"}


def secret_path(token):
    name = token.rstrip("/").rsplit("/", 1)[-1]
    return name not in SAFE_NAME and bool(SECRET_NAME.match(name))


def secret_glob(token):
    # 글롭은 실제로 펼쳐 본다. 레포 안에서 무엇과 맞는지가 기준이다.
    pattern = token if os.path.isabs(token) else os.path.join(ROOT, token)
    return any(secret_path(p) for p in glob.iglob(pattern))


def check_token(tok, globs=()):
    if tok.startswith("-") and "=" in tok:
        tok = tok.split("=", 1)[1]
    tok = tok.lstrip("<>@")
    if not tok:
        return None
    if secret_path(tok):
        return "FILE:" + tok
    if tok in globs and secret_glob(tok):
        return "GLOB:" + tok
    return None


def tokenize(cmd, posix=True):
    try:
        lexer = shlex.shlex(cmd, posix=posix, punctuation_chars=";&|()<>")
        lexer.whitespace_split = True
        lexer.commenters = ""
        return list(lexer)
    except ValueError:
        return cmd.split()


def unquoted_globs(cmd):
    # 셸은 따옴표 밖의 글롭만 펼친다. grep '.*' 같은 정규식 인자를 글롭으로 오인하지 않게 따옴표 안은 뺀다.
    out = set()
    for raw in tokenize(cmd, posix=False):
        if GLOB_META.search(re.sub(r"'[^']*'|\"[^\"]*\"", "", raw)):
            out.add("".join(tokenize(raw)))
    return out


def strip_heredocs(cmd):
    # heredoc 본문은 셸이 펼치지 않는 데이터다. 경로 문자열은 SECRET_RAW 가 따로 본다.
    return re.sub(r"<<-?\s*(['\"]?)(\w+)\1[^\n]*\n.*?\n\s*\2\s*(?:\n|$)", "\n", cmd, flags=re.S)


def scan(cmd, depth=0):
    if depth > 6:
        return None
    m = SECRET_RAW.search(cmd)
    if m:
        return "FILE:" + m.group(0)
    for a, b in re.findall(r"\$\(([^()]*)\)|`([^`]*)`", cmd):
        r = scan(a or b, depth + 1)
        if r:
            return r
    cmd = strip_heredocs(cmd)
    globs = unquoted_globs(cmd)
    words = []
    for tok in tokenize(cmd) + [";"]:
        if tok and set(tok) <= OPERATOR:
            r = check_words(words, depth, globs)
            if r:
                return r
            words = []
        else:
            words.append(tok)
    return None


def check_words(words, depth, globs):
    while words and re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", words[0]):
        words = words[1:]
    if not words:
        return None
    head = words[0].rsplit("/", 1)[-1]
    rest = words[1:]
    operands = [w for w in rest if not w.startswith("-")]
    # set -e 같은 옵션은 값을 찍지 않는다. 인자 없는 set · env · printenv · export 가 변수를 쏟는다.
    if (head == "set" and not rest) or (head in ("env", "printenv", "export", "declare") and not operands):
        return "ENV_DUMP:" + head
    if head == "printenv" and any(re.fullmatch(SECRET_VAR, w) for w in operands):
        return "ENV_VAR:" + " ".join(operands)
    if head in ("echo", "printf"):
        m = re.search(r"\$\{?(" + SECRET_VAR + r")", " ".join(rest))
        if m:
            return "ENV_VAR:" + m.group(1)
    for i, w in enumerate(words):
        r = check_token(w, globs)
        if r:
            return r
        # bash -c · eval 의 본문은 명령으로 다시 본다. grep 패턴 같은 다른 인자는 명령이 아니다.
        if (head == "eval" and i > 0) or (i > 0 and words[i - 1] in CODE_FLAGS):
            r = scan(w, depth + 1)
            if r:
                return r
    return None


def main():
    data = json.load(sys.stdin)
    tool = data.get("tool_name", "")
    args = data.get("tool_input") or {}
    if tool == "Bash":
        result = scan(args.get("command") or "")
    else:
        result = None
        for key in ("file_path", "notebook_path", "path", "glob", "pattern"):
            v = args.get(key)
            if not isinstance(v, str) or not v:
                continue
            # pattern 은 Grep 에서 정규식이라 경로 판정만 하고, 글롭은 Glob 의 pattern 과 Grep 의 glob 만 펼친다.
            globbable = key == "glob" or (key == "pattern" and tool == "Glob")
            result = check_token(v, {v} if globbable else ()) if key != "pattern" or tool == "Glob" else None
            if not result and key in ("path", "glob"):
                m = SECRET_RAW.search(v)
                result = m and "FILE:" + m.group(0)
            if result:
                break
    print(result or "OK")


if __name__ == "__main__":
    main()
