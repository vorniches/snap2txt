"""The clipboard, through the programs every system has for it."""
from __future__ import annotations

import os
import shutil
import subprocess
import sys

from .scan import Trouble

_POWERSHELL_COPY = ("[Console]::InputEncoding = New-Object Text.UTF8Encoding $false; "
                    "Set-Clipboard -Value ([Console]::In.ReadToEnd())")
_POWERSHELL_PASTE = ("[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; "
                     "[Console]::Out.Write((Get-Clipboard -Raw))")


def _commands() -> list[tuple[list[str], list[str]]]:
    """Pairs of commands to copy and to paste, the most fitting first."""
    if sys.platform == "darwin":
        return [(["pbcopy"], ["pbpaste"])]
    shell = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"]
    windows = [([*shell, _POWERSHELL_COPY], [*shell, _POWERSHELL_PASTE])]
    if sys.platform == "win32":
        return windows
    found = []
    if os.environ.get("WAYLAND_DISPLAY"):
        found.append((["wl-copy"], ["wl-paste", "--no-newline"]))
    if os.environ.get("DISPLAY"):
        found += [(["xclip", "-selection", "clipboard"], ["xclip", "-selection", "clipboard", "-o"]),
                  (["xsel", "--clipboard", "--input"], ["xsel", "--clipboard", "--output"])]
    if os.environ.get("TERMUX_VERSION"):
        found.append((["termux-clipboard-set"], ["termux-clipboard-get"]))
    # Linux inside Windows.
    return found + (windows if os.environ.get("WSL_DISTRO_NAME") else [])


def _run(which: int, data: bytes | None) -> bytes:
    # pbcopy and pbpaste take the encoding from the locale, which may be missing.
    env = {**os.environ, "LC_ALL": "en_US.UTF-8"} if sys.platform == "darwin" else None
    for pair in _commands():
        command = pair[which]
        if not shutil.which(command[0]):
            continue
        try:
            # Programs that copy may stay in the background, so their output is not waited for.
            done = subprocess.run(command, input=data, env=env, timeout=30, check=True,
                                  stdout=subprocess.DEVNULL if which == 0 else subprocess.PIPE,
                                  stderr=subprocess.DEVNULL)
            return done.stdout or b""
        except (OSError, subprocess.SubprocessError):
            continue
    raise Trouble("There is no clipboard here. "
                  + ("Write to a file with -o, or to the terminal with --stdout." if which == 0 else
                     "Save the message to a file and name it, or pipe it in and use `-` as the name."))


def copy(text: str) -> None:
    _run(0, text.encode("utf-8"))


def paste() -> str:
    return _run(1, None).decode("utf-8", errors="replace")
