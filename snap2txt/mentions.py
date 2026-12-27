"""Which files of the project a message asks for."""
from __future__ import annotations

import re

_BEFORE = r"(?<![\w./~-])(?:\./)?"
_AFTER = r"(?![\w/-])(?!\.\w)"


def find(message: str, paths: list[str]) -> tuple[list[str], dict[str, list[str]]]:
    """Paths the message names, and names that fit several files."""
    text = message.replace("\\", "/")
    fits: dict[str, list[str]] = {}
    for path in paths:
        parts = path.split("/")
        for i in range(len(parts)):
            name = "/".join(parts[i:])
            if name in text:
                fits.setdefault(name, []).append(path)
    found, unclear = set(), {}
    for name, candidates in fits.items():
        pattern = _BEFORE + re.escape(name) + _AFTER
        if "." not in name and "/" not in name and name.islower():
            # A file called `test` or `run` is a common word unless it is set as code.
            pattern = "`" + re.escape(name) + "`"
        if not re.search(pattern, text):
            continue
        if name in candidates:
            found.add(name)
        elif len(candidates) == 1:
            found.add(candidates[0])
        else:
            unclear[name] = candidates
    unclear = {name: c for name, c in unclear.items() if not found & set(c)}
    return [p for p in paths if p in found], unclear
