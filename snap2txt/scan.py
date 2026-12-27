"""The files of a project: which are shown, and which of them may leave with their contents."""
from __future__ import annotations

import hashlib
import os
import stat
from dataclasses import dataclass, field
from pathlib import Path

from .ignore import GENERATED_RULES, NOISE_RULES, SECRET_RULES, VCS, Rules
from .text import decode, secret_line, unix

MAGIC = "snap2txt snapshot"
DEFAULT_OUTPUT = "project_contents.txt"
MAX_BYTES = 1_000_000


class Trouble(Exception):
    """Something the person has to know or decide. Printed without a traceback."""


@dataclass
class File:
    path: str
    text: str | None = None
    # Why the contents are held back.
    note: str = ""
    digest: str | None = None
    # The line of a secret found inside.
    secret_at: int | None = None


@dataclass
class Selection:
    paths: list[str] = field(default_factory=list)
    include: Rules | None = None
    exclude: Rules | None = None

    def __contains__(self, path: str) -> bool:
        return ((not self.paths or any(p in ("", path) or path.startswith(p + "/") for p in self.paths))
                and (self.include is None or self.include.covers(path))
                and (self.exclude is None or not self.exclude.covers(path)))

    @property
    def partial(self) -> bool:
        return bool(self.paths or self.include or self.exclude)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _rules(path: Path) -> Rules | None:
    try:
        return Rules(path.read_text("utf-8", errors="replace").splitlines())
    except OSError:
        return None


def is_output(path: Path) -> bool:
    """Whether a file was written by snap2txt."""
    try:
        with path.open("rb") as f:
            head = f.read(len(MAGIC))
    except OSError:
        return False
    old = path.name == DEFAULT_OUTPUT and MAGIC.encode() != head and head == b"Project Structure"
    return head == MAGIC.encode() or old


class Project:
    def __init__(self, root: Path, encoding: str | None = None, allow_secrets: bool = False):
        self.root = Path(os.path.realpath(root))
        self.encoding = encoding
        self.allow_secrets = allow_secrets
        top = next((p for p in (self.root, *self.root.parents) if (p / ".git").exists()), self.root)
        self.offset = self.root.relative_to(top).as_posix()
        self.offset = "" if self.offset == "." else self.offset + "/"
        # Rules of git by the folder they lie in, relative to the top of the repository.
        self.git: list[tuple[str, Rules]] = []
        exclude = _rules(top / ".git" / "info" / "exclude")
        if exclude:
            self.git.append(("", exclude))
        folder = top
        for part in [""] + self.offset.split("/")[:-1]:
            folder = folder / part
            if folder != self.root:
                self._add_gitignore(folder, folder.relative_to(top).as_posix())
        self.own = _rules(self.root / ".snapignore") or Rules([])

    def _add_gitignore(self, folder: Path, base: str) -> bool:
        rules = _rules(folder / ".gitignore")
        if rules:
            self.git.append(("" if base in (".", "") else base.rstrip("/") + "/", rules))
        return bool(rules)

    def _ignored(self, path: str, is_dir: bool) -> bool:
        own = self.own.match(path, is_dir)
        if own is not None:
            return own
        full = self.offset + path
        for base, rules in reversed(self.git):
            if full.startswith(base):
                found = rules.match(full[len(base):], is_dir)
                if found is not None:
                    return found
        return bool(NOISE_RULES.match(path, is_dir))

    def files(self, start: str = "") -> list[File]:
        """Every file that is not ignored, below `start`."""
        out: list[File] = []
        parts = start.split("/") if start else []
        above = ["/".join(parts[:i]) for i in range(len(parts))]
        pushed = sum(self._add_gitignore(self.root / folder, self.offset + folder) for folder in above)
        self._walk(self.root / start if start else self.root, start, out)
        del self.git[len(self.git) - pushed:]
        return out

    def _walk(self, folder: Path, base: str, out: list[File]) -> None:
        pushed = self._add_gitignore(folder, self.offset + base)
        try:
            entries = sorted(os.scandir(folder), key=lambda e: (e.is_dir(follow_symlinks=False), e.name))
        except OSError:
            entries = []
        for entry in entries:
            path = f"{base}/{entry.name}" if base else entry.name
            if entry.name in VCS:
                continue
            is_dir = entry.is_dir(follow_symlinks=False)
            if self._ignored(path, is_dir):
                continue
            if is_dir:
                self._walk(Path(entry.path), path, out)
            elif not path.isprintable():
                # A line break in a name could pass for text of the snapshot.
                out.append(File(ascii(path)[1:-1], note="unusual name"))
            elif entry.is_symlink():
                out.append(File(path, note="link"))
            elif entry.is_file() and not is_output(Path(entry.path)):
                out.append(File(path))
        if pushed:
            self.git.pop()

    def named(self, given: str) -> str:
        """A path from the command line, relative to the project."""
        absolute = Path(os.path.abspath(given))
        absolute = Path(os.path.realpath(absolute.parent)) / absolute.name if absolute.name else absolute
        try:
            path = absolute.relative_to(self.root).as_posix()
        except ValueError:
            if Path(os.path.realpath(absolute)) == self.root:
                return ""
            raise Trouble(f"{given} is outside of this folder. Run snap2txt in the folder of the project.") from None
        if not os.path.lexists(absolute):
            raise Trouble(f"{given} does not exist.")
        if set(path.split("/")) & VCS:
            raise Trouble(f"{given} belongs to version control and is never included.")
        return "" if path == "." else path

    def scan(self, paths: list[str]) -> list[File]:
        """All files that are not ignored, and those named in `paths` even if they are."""
        files = {f.path: f for f in self.files()}
        for path in paths:
            target = self.root / path
            if target.is_dir() and not target.is_symlink():
                if not any(p.startswith(path + "/") for p in files):
                    files.update((f.path, f) for f in self.files(path))
            elif path not in files:
                files[path] = File(path, note="link" if target.is_symlink() else "")
        # Files of a folder come before its subfolders.
        return sorted(files.values(), key=lambda f: [(i < f.path.count("/"), p) for i, p in enumerate(f.path.split("/"))])

    def read(self, file: File, named: bool = False) -> File:
        """Fill in the contents, or the reason there are none. `named` files are taken at any size."""
        if file.note:
            return file
        target = self.root / file.path
        kept = self.own.match(file.path) is False
        if SECRET_RULES.match(file.path) and not kept and not self.allow_secrets:
            file.note = "may hold secrets"
            return file
        if GENERATED_RULES.match(file.path) and not kept and not named:
            file.note = "generated"
            return file
        try:
            info = target.lstat()
            if not stat.S_ISREG(info.st_mode):
                file.note = "not a regular file"
                return file
            if info.st_size > MAX_BYTES and not kept and not named:
                file.note = f"{info.st_size / 1e6:.1f} MB"
                return file
            data = target.read_bytes()
        except OSError as e:
            file.note = f"cannot be read: {e.strerror}"
            return file
        found = decode(data, self.encoding)
        if found is None:
            file.note = "binary"
            return file
        text = unix(found.text)
        line = None if kept or self.allow_secrets else secret_line(text)
        if line:
            file.note, file.secret_at = "may hold secrets", line
            return file
        file.text, file.digest = text, digest(data)
        return file


def is_secret(path: str) -> bool:
    return SECRET_RULES.covers(path)
