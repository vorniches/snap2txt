"""The blocks in an answer of a model. Everything outside of them is left alone."""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .text import unix

OPS = ("edit", "create", "rewrite", "delete")
_OPEN = re.compile(r"([ \t]*)@@snap(?:[ \t]+(\S+))?(?:[ \t]+(.+?))?[ \t]*")
_MARK = re.compile(r"@@(find|replace|end)[ \t]*")
_ESCAPED = re.compile(r"@@@+(?:snap\b.*|(?:find|replace|end)[ \t]*)")
_FENCE = re.compile(r"[ \t]*(`{3,}|~{3,})[^`]*")
# In these files a code block can be part of the text.
_MARKUP = (".md", ".mdx", ".markdown", ".rst", ".txt", ".mdc", ".qmd")


@dataclass
class Block:
    op: str
    path: str
    # Its number in the answer, from 1.
    number: int
    lines: list[str] = field(default_factory=list)
    # What to look for and what to put there.
    pairs: list[tuple[list[str], list[str]]] = field(default_factory=list)


def _unquote(path: str) -> str:
    return path[1:-1] if len(path) > 1 and path[0] == path[-1] and path[0] in "`\"'" else path


def _unfence(lines: list[str], path: str) -> list[str]:
    """Models sometimes put a code block inside of the markers instead of around them."""
    full = [i for i, line in enumerate(lines) if line.strip()]
    if path.lower().endswith(_MARKUP) or len(full) < 2:
        return lines
    first, last = lines[full[0]], lines[full[-1]]
    opening = _FENCE.fullmatch(first)
    if opening and last.strip() == opening[1]:
        return lines[full[0] + 1:full[-1]]
    return lines


def parse(answer: str) -> tuple[list[Block], list[str]]:
    """The blocks, and what is wrong with the way they are written."""
    blocks: list[Block] = []
    problems: list[str] = []
    block, indent, part = None, "", None
    parts: list[tuple[str, list[str]]] = []

    def close() -> None:
        where = f"Block {block.number}, {block.op} {block.path}"
        names = [name for name, _ in parts]
        if block.op == "edit":
            if len(names) < 3 or len(names) % 2 == 0 or names[1::2] != ["find"] * (len(names) // 2) \
                    or names[2::2] != ["replace"] * (len(names) // 2):
                problems.append(f"{where}: needs pairs of @@find and @@replace.")
                return
            if any(line.strip() for line in parts[0][1]):
                problems.append(f"{where}: there are lines before @@find.")
                return
            texts = [_unfence(lines, block.path) for _, lines in parts[1:]]
            block.pairs = list(zip(texts[::2], texts[1::2]))
            if any(not any(line.strip() for line in find) for find, _ in block.pairs):
                problems.append(f"{where}: @@find is empty, so there is no telling where the change goes.")
                return
        elif len(names) > 1:
            problems.append(f"{where}: @@find and @@replace belong to edit only.")
            return
        elif block.op == "delete":
            if any(line.strip() and not _FENCE.fullmatch(line) for line in parts[0][1]):
                problems.append(f"{where}: a delete block has no lines.")
                return
        else:
            block.lines = _unfence(parts[0][1], block.path)
        blocks.append(block)

    count = 0
    for line in unix(answer).split("\n"):
        opening = _OPEN.fullmatch(line)
        if opening:
            if block:
                problems.append(f"Block {block.number}, {block.op} {block.path}: has no @@end. Was the answer cut off?")
            count += 1
            block, indent, op, path = None, opening[1], (opening[2] or "").lower(), _unquote(opening[3] or "")
            if op not in OPS or not path:
                problems.append(f"Block {count}: `{line.strip()}` is not one of @@snap {' / '.join(OPS)} followed by a path.")
                block = Block("", path, count)
            else:
                block = Block(op, path, count)
            parts = [("", [])]
            continue
        # A block inside of a list is indented as a whole.
        line = line[len(indent):] if line.startswith(indent) else line.lstrip(" \t") if indent else line
        mark = _MARK.fullmatch(line)
        if not block:
            if mark:
                problems.append(f"`{line.strip()}` stands outside of a block. One @@end closes the whole block.")
            continue
        if mark and mark[1] == "end":
            if block.op:
                close()
            block, indent = None, ""
        elif mark:
            parts.append((mark[1], []))
        else:
            parts[-1][1].append(line[1:] if _ESCAPED.fullmatch(line) else line)
    if block:
        problems.append(f"Block {block.number}, {block.op} {block.path}: has no @@end. Was the answer cut off?")
    return blocks, problems
