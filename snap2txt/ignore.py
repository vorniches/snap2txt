"""Patterns in .gitignore syntax, and the lists snap2txt brings along."""
from __future__ import annotations

import re

# Version control data. Nothing brings it back.
VCS = {".git", ".hg", ".svn", ".jj"}

# Dependencies, caches and leftovers of tools. Skipped even without a .gitignore.
NOISE = """
node_modules/
bower_components/
__pycache__/
*.py[co]
.venv/
venv/
.tox/
.nox/
.mypy_cache/
.pytest_cache/
.ruff_cache/
*.egg-info/
.next/
.nuxt/
.svelte-kit/
.gradle/
.terraform/
.idea/
.DS_Store
Thumbs.db
""".split()

# Named in the list of files, but their contents stay here.
SECRETS = """
.env
.env.*
*.env
*.env.*
.envrc
!*.example
!*.sample
!*.template
!example.env
!sample.env
*.pem
*.key
*.p12
*.pfx
*.jks
*.keystore
*.kdbx
id_rsa
id_dsa
id_ecdsa
id_ed25519
.netrc
.pypirc
.htpasswd
.git-credentials
""".split()

# Written by tools and of little use in a chat. Named, without contents.
GENERATED = """
package-lock.json
npm-shrinkwrap.json
yarn.lock
pnpm-lock.yaml
bun.lock
bun.lockb
uv.lock
poetry.lock
Pipfile.lock
Cargo.lock
composer.lock
Gemfile.lock
go.sum
flake.lock
*.min.js
*.min.css
*.map
""".split()


def _translate(pattern: str) -> str:
    """The regular expression of one pattern without its leading and trailing slash."""
    out, i, n = [], 0, len(pattern)
    while i < n:
        c = pattern[i]
        i += 1
        if c == "*":
            start = i - 1
            while i < n and pattern[i] == "*":
                i += 1
            whole = (start == 0 or pattern[start - 1] == "/") and (i == n or pattern[i] == "/")
            if i - start > 1 and whole:
                if i == n:
                    out.append(".+")
                else:
                    out.append("(?:.*/)?")
                    i += 1
            else:
                out.append("[^/]*")
        elif c == "?":
            out.append("[^/]")
        elif c == "\\":
            if i == n:
                raise re.error("trailing backslash")
            out.append(re.escape(pattern[i]))
            i += 1
        elif c == "[":
            negated = i < n and pattern[i] in "!^"
            i += negated
            chars, first = [], True
            while True:
                if i >= n:
                    raise re.error("unclosed character class")
                c = pattern[i]
                i += 1
                if c == "]" and not first:
                    break
                first = False
                if c == "\\" and i < n:
                    c = pattern[i]
                    i += 1
                    chars.append(re.escape(c))
                elif c == "-":
                    chars.append("-")
                else:
                    chars.append(re.escape(c))
            out.append("(?!/)[" + ("^" if negated else "") + "".join(chars) + "]")
        else:
            out.append(re.escape(c))
    return "".join(out)


class Rules:
    """Patterns of one file. Paths are relative to the folder that file lies in."""

    def __init__(self, lines, ignore_case: bool = False):
        self.rules = []
        for line in lines:
            line = line.rstrip("\r\n")
            while line.endswith(" ") and not line.endswith("\\ "):
                line = line[:-1]
            if not line or line.startswith("#"):
                continue
            ignored = not line.startswith("!")
            if not ignored:
                line = line[1:]
            only_dir = line.endswith("/")
            line = line[:-1] if only_dir else line
            anchored = "/" in line
            line = line[1:] if line.startswith("/") else line
            if not line:
                continue
            try:
                regex = re.compile(("" if anchored else "(?:.*/)?") + _translate(line) + r"\Z",
                                   re.DOTALL | (re.IGNORECASE if ignore_case else 0))
            except re.error:
                # Git takes a broken pattern for one that matches nothing.
                continue
            self.rules.append((ignored, only_dir, regex))

    def match(self, path: str, is_dir: bool = False):
        """True: ignored. False: brought back with `!`. None: not mentioned."""
        for ignored, only_dir, regex in reversed(self.rules):
            if (is_dir or not only_dir) and regex.match(path):
                return ignored
        return None

    def covers(self, path: str) -> bool:
        """Whether the file or a folder above it matches."""
        found, parts = None, path.split("/")
        for i in range(1, len(parts) + 1):
            here = self.match("/".join(parts[:i]), i < len(parts))
            found = found if here is None else here
        return bool(found)


NOISE_RULES = Rules(NOISE)
SECRET_RULES = Rules(SECRETS, ignore_case=True)
GENERATED_RULES = Rules(GENERATED)
