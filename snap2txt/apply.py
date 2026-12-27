"""Turning blocks into changes of files, writing them all or none, and taking them back."""
from __future__ import annotations

import base64
import difflib
import json
import os
import re
import stat
import tempfile
import time
import unicodedata
from dataclasses import dataclass, field
from pathlib import Path

from . import state
from .ignore import VCS
from .reply import Block
from .scan import Trouble, digest, is_secret
from .text import Text, decode, lines_of, newline_of

KEEP = 20
_LEFT_OUT = re.compile(
    r"^\s*(?:#|//|/\*|<!--|--|;|\{/\*)?\s*(?:\.{3}|\u2026)\s*(?:\*/|-->|\*/\})?\s*$"
    r"|(?:\.{3}|\u2026).*\b(?:rest|remain\w*|existing|unchanged|same)\b"
    r"|\brest of (?:the |your )?(?:code|file|function|class)\b|\bостально\w+ (?:код|част)", re.I)


@dataclass
class Change:
    path: str
    before: bytes | None
    after: bytes | None
    mode: int | None = None
    warnings: list[str] = field(default_factory=list)


@dataclass
class Problem:
    text: str
    # The file whose current contents help the model to correct itself.
    show: str | None = None


def check_path(root: Path, given: str) -> str:
    """The path of a block as one inside the project. Raises Trouble when it leads anywhere else."""
    path = given if os.path.lexists(root / given) and "\\" in given else given.replace("\\", "/")
    while path.startswith("./"):
        path = path[2:]
    parts = path.split("/")
    if path.startswith(("/", "~")) or re.match(r"[A-Za-z]:", path) or not path or {"", ".", ".."} & set(parts):
        raise Trouble("the path has to lead to a file inside the project")
    if any(unicodedata.category(c) in ("Cc", "Cf", "Cs", "Zl", "Zp") for c in path):
        raise Trouble("the path has invisible characters")
    if any(p.lower().rstrip(". ") in VCS or p.lower().startswith("git~") for p in parts):
        raise Trouble("files of version control are off limits")
    if os.name == "nt" and any(":" in p or p != p.rstrip(". ") for p in parts):
        raise Trouble("Windows does not allow this name")
    if is_secret(path):
        raise Trouble("files that may hold secrets are off limits")
    here = root
    for i, part in enumerate(parts):
        here = here / part
        try:
            mode = here.lstat().st_mode
        except (FileNotFoundError, NotADirectoryError):
            break
        except OSError as e:
            raise Trouble(f"the path cannot be used: {e.strerror}") from None
        if stat.S_ISLNK(mode) or getattr(here, "is_junction", lambda: False)():
            raise Trouble("the path goes through a link")
        if i < len(parts) - 1 and not stat.S_ISDIR(mode):
            raise Trouble(f"{'/'.join(parts[:i + 1])} is a file, not a folder")
        if i == len(parts) - 1 and not stat.S_ISREG(mode):
            raise Trouble("this is not a file")
    return path


def _places(lines: list[str], find: list[str]) -> list[int]:
    n = len(find)
    return [i for i in range(len(lines) - n + 1) if lines[i:i + n] == find]


def replace_lines(text: str, find: list[str], new: list[str]) -> str:
    """Swap the lines that match `find`. The line endings of all others stay as they are."""
    whole = lines_of(text)
    bare = [line.rstrip("\r\n") for line in whole]
    places = _places(bare, find)
    if not places:
        # Chats and editors drop spaces at the ends of lines.
        places = _places([line.rstrip() for line in bare], [line.rstrip() for line in find])
    if not places:
        already = new and any(line.strip() for line in new) and _places(bare, new)
        raise Trouble("the lines after @@find are not in the file"
                      + (", but the lines after @@replace already are" if already else ""))
    if len(places) > 1:
        shown = ", ".join(str(p + 1) for p in places[:5])
        raise Trouble(f"the lines after @@find occur {len(places)} times (at lines {shown}). Quote more lines around them")
    start, end = places[0], places[0] + len(find)
    newline = newline_of(text)
    put = [line + newline for line in new]
    if put:
        last = whole[end - 1]
        put[-1] = new[-1] + last[len(last.rstrip("\r\n")):]
    elif end == len(whole) and start and not whole[-1].endswith(("\n", "\r")):
        # The last line goes away, and with it the line break before it.
        whole[start - 1] = bare[start - 1]
    return "".join(whole[:start] + put + whole[end:])


def _left_out(new: list[str], old: str) -> str | None:
    known = {line.strip() for line in old.splitlines()}
    return next((line.strip() for line in new if _LEFT_OUT.search(line) and line.strip() not in known), None)


def plan(root: Path, blocks: list[Block], encoding: str | None = None) -> tuple[list[Change], list[Problem]]:
    """Work out every change in memory. Nothing is written here."""
    changes: dict[str, Change] = {}
    texts: dict[str, Text | None] = {}
    problems: list[Problem] = []
    for block in blocks:
        where = f"Block {block.number}, {block.op} {block.path}"
        try:
            path = check_path(root, block.path)
        except Trouble as e:
            problems.append(Problem(f"{where}: {e}."))
            continue
        twin = next((p for p in changes if p != path and p.casefold() == path.casefold()), None)
        if twin:
            problems.append(Problem(f"{where}: differs from {twin} only in upper and lower case."))
            continue
        if path not in changes:
            target = root / path
            try:
                before = target.read_bytes() if target.exists() else None
                mode = stat.S_IMODE(target.stat().st_mode) if before is not None else None
            except OSError as e:
                problems.append(Problem(f"{where}: cannot be read: {e.strerror}."))
                continue
            changes[path] = Change(path, before, before, mode)
            texts[path] = decode(before, encoding) if before is not None else None
        change, text = changes[path], texts[path]

        if block.op == "create" and change.after is not None:
            if text and lines_of(text.text) == [line + "\n" for line in block.lines]:
                continue
            problems.append(Problem(f"{where}: the file exists already. Use edit or rewrite.", path))
            continue
        if block.op != "create" and change.after is None:
            problems.append(Problem(f"{where}: there is no such file."))
            continue
        if block.op == "delete":
            change.after, texts[path] = None, None
            continue
        if block.op != "create" and text is None:
            problems.append(Problem(f"{where}: this is a binary file."))
            continue

        failed = False
        if block.op == "edit":
            new = text.text
            for i, (find, put) in enumerate(block.pairs, 1):
                try:
                    left_out = _left_out(put, "\n".join(find))
                    new = replace_lines(new, find, put)
                except Trouble as e:
                    pair = f", change {i}" if len(block.pairs) > 1 else ""
                    problems.append(Problem(f"{where}{pair}: {e}.", path))
                    failed = True
                    break
                if left_out:
                    change.warnings.append(f"code may be left out: {left_out}")
        else:
            newline = newline_of(text.text) if text else "\n"
            new = "".join(line + newline for line in block.lines)
            old = text.text if text else ""
            was, now = len(lines_of(old)), len(block.lines)
            if was >= 20 and now < was / 2:
                change.warnings.append(f"the file shrinks from {was} to {now} lines")
            left_out = _left_out(block.lines, old)
            if left_out:
                change.warnings.append(f"code may be left out: {left_out}")
        if failed:
            continue
        made = Text(new, text.codec, text.bom) if text else Text(new)
        try:
            change.after = made.encode()
        except UnicodeEncodeError as e:
            problems.append(Problem(f"{where}: the file is stored as {made.codec}, which has no {e.object[e.start]!r}."))
            continue
        texts[path] = made
    return [c for c in changes.values() if c.before != c.after], problems


def visible(text: str) -> str:
    """Control characters written out, so that an answer cannot hide lines in the terminal."""
    return "".join(c if c == "\t" or (unicodedata.category(c) != "Cc" and c not in "\u202a\u202b\u202c\u202d\u202e"
                                      "\u2066\u2067\u2068\u2069\u200e\u200f") else ascii(c)[1:-1] for c in text)


def diff(change: Change, encoding: str | None = None) -> list[str]:
    def side(data: bytes | None) -> list[str] | None:
        if data is None:
            return []
        found = decode(data, encoding)
        return [line.rstrip("\r\n") for line in lines_of(found.text)] if found else None

    old, new = side(change.before), side(change.after)
    if old is None or new is None:
        return ["(binary file)"]
    return [visible(line) for line in list(difflib.unified_diff(old, new, lineterm="", n=3))[2:]]


def _put(target: Path, data: bytes, mode: int | None) -> None:
    handle, part = tempfile.mkstemp(dir=target.parent, prefix=".snap2txt-")
    try:
        with os.fdopen(handle, "wb") as f:
            f.write(data)
        if mode is None:
            umask = os.umask(0)
            os.umask(umask)
            mode = 0o666 & ~umask
        os.chmod(part, mode)
        os.replace(part, target)
    except BaseException:
        if os.path.exists(part):
            os.unlink(part)
        raise


def _read(target: Path) -> bytes | None:
    try:
        return target.read_bytes()
    except (FileNotFoundError, NotADirectoryError):
        return None


def _restore(root: Path, files: list[dict], folders: list[str]) -> None:
    for item in files:
        target = root / item["path"]
        before = None if item["before"] is None else base64.b64decode(item["before"])
        if _read(target) == before:
            continue
        if before is None:
            target.unlink()
        else:
            target.parent.mkdir(parents=True, exist_ok=True)
            _put(target, before, item["mode"])
    for folder in sorted(folders, key=len, reverse=True):
        try:
            (root / folder).rmdir()
        except OSError:
            pass


def commit(root: Path, changes: list[Change]) -> None:
    """Write all changes. If one fails, those before it are taken back."""
    for change in changes:
        check_path(root, change.path)
        if _read(root / change.path) != change.before:
            raise Trouble(f"{change.path} was changed in the meantime. Nothing was written.")
    folders = []
    for change in changes:
        if change.after is not None:
            above = change.path.split("/")[:-1]
            folders += [p for i in range(1, len(above) + 1)
                        if not (root / (p := "/".join(above[:i]))).exists() and p not in folders]
    files = [{"path": c.path, "mode": c.mode,
              "before": None if c.before is None else base64.b64encode(c.before).decode(),
              "after": None if c.after is None else digest(c.after)} for c in changes]
    history = state.folder(root) / "undo"
    history.mkdir(exist_ok=True, mode=0o700)
    # Written first: if the program is stopped halfway, undo still knows what was there.
    entry = history / f"{time.time_ns():020d}.json"
    state.write_json(entry, {"files": files, "folders": folders})
    try:
        for change in changes:
            target = root / change.path
            if change.after is None:
                target.unlink()
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                _put(target, change.after, change.mode)
    except BaseException as e:
        _restore(root, files, folders)
        entry.unlink()
        if isinstance(e, OSError):
            raise Trouble(f"Could not write: {e}. Nothing was changed.") from None
        raise
    for old in sorted(history.glob("*.json"))[:-KEEP]:
        old.unlink()


def undo(root: Path) -> list[str]:
    """Take back the last answer. Returns the paths it touched."""
    entries = sorted((state.folder(root) / "undo").glob("*.json"))
    if not entries:
        raise Trouble("There is nothing to undo.")
    data = json.loads(entries[-1].read_text("utf-8"))
    changed = []
    for item in data["files"]:
        check_path(root, item["path"])
        now = _read(root / item["path"])
        before = None if item["before"] is None else digest(base64.b64decode(item["before"]))
        if (None if now is None else digest(now)) not in (before, item["after"]):
            changed.append(item["path"])
    if changed:
        raise Trouble("Changed since the answer was applied: " + ", ".join(changed)
                      + ". Undo would lose those changes, so nothing was done.")
    _restore(root, data["files"], data["folders"])
    entries[-1].unlink()
    return [item["path"] for item in data["files"]]
