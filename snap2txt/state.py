"""What the chat has seen of a project, and what is needed to undo an answer. Kept outside of the project."""
from __future__ import annotations

import hashlib
import json
import os
import sys
import tempfile
from pathlib import Path


def folder(root: Path) -> Path:
    home = os.environ.get("SNAP2TXT_STATE")
    if not home and sys.platform == "win32":
        home = os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "snap2txt")
    elif not home:
        home = os.path.join(os.environ.get("XDG_STATE_HOME") or os.path.expanduser("~/.local/state"), "snap2txt")
    name = hashlib.sha256(str(root).encode("utf-8", "surrogateescape")).hexdigest()[:16]
    path = Path(home) / name
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    return path


def write_json(path: Path, data) -> None:
    handle, part = tempfile.mkstemp(dir=path.parent)
    with os.fdopen(handle, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(part, path)


class Seen:
    """The files the chat knows: by the digest of the contents it was given, or None for those only named to it."""

    def __init__(self, root: Path):
        self.path = folder(root) / "seen.json"
        try:
            self.files: dict[str, str | None] | None = json.loads(self.path.read_text("utf-8"))
        except (OSError, ValueError):
            self.files = None

    def save(self) -> None:
        write_json(self.path, self.files or {})
