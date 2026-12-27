"""The text that goes into the chat."""
from __future__ import annotations

import re
from collections import Counter

from .prompt import RULES
from .scan import MAGIC, File
from .text import tokens, weigh

_LANGUAGES = {
    "py": "python", "js": "javascript", "mjs": "javascript", "cjs": "javascript", "ts": "typescript", "rb": "ruby",
    "rs": "rust", "kt": "kotlin", "cs": "csharp", "sh": "bash", "zsh": "bash", "yml": "yaml", "md": "markdown",
    "h": "c", "hpp": "cpp", "cc": "cpp", "ps1": "powershell", "tf": "hcl",
}
_PLAIN = {"txt", "log", "example", "sample", "lock"}
TOO_BIG = "left out to fit --max-tokens"


def fenced(path: str, text: str, title: str | None = None) -> str:
    """One file as a code block. The fence is longer than any in the file."""
    longest = max((len(m) for m in re.findall(r"^\s*(`{3,})", text, re.M)), default=2)
    fence = "`" * (longest + 1)
    name = path.rsplit("/", 1)[-1]
    ext = name.rsplit(".", 1)[-1].lower() if "." in name else ""
    language = "" if ext in _PLAIN or not re.fullmatch(r"[a-z0-9+#]+", ext) else _LANGUAGES.get(ext, ext)
    body = text if text.endswith("\n") or not text else text + "\n"
    return f"### {title or path}\n{fence}{language}\n{body}{fence}\n"


def listing(files: list[File], selected: set[str], limit: int | None = None) -> str:
    """The names of all files. Beyond `limit` tokens, files that were not asked for are counted by folder."""
    def line(f: File) -> str:
        return f.path + (" *" if f.text is not None else f" ({f.note})" if f.note else "")

    whole = "\n".join(line(f) for f in files)
    if limit is None or tokens(whole) <= limit:
        return whole
    rest = Counter(f.path.rpartition("/")[0] for f in files if f.path not in selected)
    return "\n".join([line(f) for f in files if f.path in selected]
                     + [f"{folder or '.'}/ ({n} more file{'s' * (n > 1)})" for folder, n in sorted(rest.items())])


def head(name: str, what: str) -> str:
    return f"{MAGIC} of {name}\n\n{what}\n"


def full(name: str, files: list[File], selected: set[str], rules: bool, max_tokens: int | None) -> tuple[str, list[str]]:
    """The intro with the list of files, and the files one by one. Drops the heaviest until all fits."""
    def intro() -> str:
        return (head(name, "The files of the project. The contents of those marked * follow.")
                + f"\n## Files\n\n{listing(files, selected, max_tokens // 3 if max_tokens else None)}\n")

    blocks = {f.path: fenced(f.path, f.text) for f in files if f.text is not None}
    if max_tokens:
        room = max_tokens - tokens(intro()) - (tokens(RULES) if rules else 0) - 10
        weights = {path: tokens(block) for path, block in blocks.items()}
        total = sum(weights.values())
        by_path = {f.path: f for f in files}
        for path in sorted(weights, key=lambda p: -weights[p]):
            # A note in the list takes a few tokens as well.
            if total <= room:
                break
            total -= weights[path]
            room -= 10
            del blocks[path]
            by_path[path].text, by_path[path].note = None, TOO_BIG
    return intro(), list(blocks.values())


def join(intro: str, blocks: list[str], rules: bool) -> str:
    parts = [intro]
    if blocks:
        parts.append("## Contents\n\n" + "\n".join(blocks))
    if rules:
        parts.append(RULES)
    return "\n".join(parts)


def _pieces(block: str, limit: int) -> list[str]:
    """A file that is larger than one message, cut between lines."""
    if tokens(block) <= limit:
        return [block]
    title, fence, *body = block.rstrip("\n").split("\n")
    path, close = title[4:], body.pop()
    out, chunk, size, first = [], [], 0, 1
    room = max(1, limit - tokens(title + fence + close) - 20)
    for number, line in enumerate(body, 1):
        weight = weigh(line + "\n")
        if chunk and size + weight > room:
            out.append((first, number - 1, chunk))
            chunk, size, first = [], 0, number
        chunk.append(line)
        size += weight
    out.append((first, len(body), chunk))
    return [f"### {path} (lines {a}-{b} of {len(body)})\n{fence}\n" + "\n".join(c) + f"\n{close}\n" for a, b, c in out]


def split(name: str, intro: str, blocks: list[str], rules: bool, limit: int) -> list[str]:
    """The snapshot as several messages of at most `limit` tokens."""
    whole = join(intro, blocks, rules)
    if tokens(whole) <= limit:
        return [whole]
    room = max(1, limit - 60)
    parts, current, size = [], "", 0
    units = [p for b in [intro] for p in _lines(b, room)]
    units += [p for b in blocks for p in _pieces(b, room)]
    units += [RULES] if rules else []
    for unit in units:
        weight = weigh(unit) + 1
        if current and size + weight > room:
            parts.append(current)
            current, size = "", 0
        current += ("\n" if current else "") + unit
        size += weight
    parts.append(current)
    out = []
    for i, part in enumerate(parts, 1):
        last = i == len(parts)
        what = f"Part {i} of {len(parts)}. " + ("This was the last part." if last else
                                                'More parts follow. Reply only "OK" until the last one.')
        part = part.split("\n", 2)[2] if part.startswith(MAGIC) else part
        out.append(head(name, what) + "\n" + part)
    return out


def _lines(text: str, limit: int) -> list[str]:
    out, chunk, size = [], "", 0
    for line in text.splitlines(keepends=True):
        weight = weigh(line)
        if chunk and size + weight > limit:
            out.append(chunk)
            chunk, size = "", 0
        chunk += line
        size += weight
    return out + [chunk]
