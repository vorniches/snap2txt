"""Files as text: their encoding, line endings, and what looks like a secret in them."""
from __future__ import annotations

import codecs
import math
import re
from dataclasses import dataclass

_BOMS = [(codecs.BOM_UTF8, "utf-8"), (codecs.BOM_UTF16_LE, "utf-16-le"), (codecs.BOM_UTF16_BE, "utf-16-be")]
_CONTROL = re.compile(rb"[\x00-\x08\x0e-\x1a\x1c-\x1f]")
_LINE = re.compile(r"[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+\Z")


@dataclass
class Text:
    """A decoded file that can be turned into the same bytes again."""
    text: str
    codec: str = "utf-8"
    bom: bytes = b""

    def encode(self) -> bytes:
        return self.bom + self.text.encode(self.codec)


def _legacy_codec(data: bytes) -> str:
    """Cyrillic words are runs of high bytes, in Western text such bytes stand alone."""
    high = re.findall(rb"[\x80-\xff]+", data)
    in_runs = sum(len(run) for run in high if len(run) > 1)
    return "cp1251" if in_runs > 0.6 * sum(map(len, high)) else "cp1252"


def decode(data: bytes, fallback: str | None = None) -> Text | None:
    """The text of a file, or None when it is binary. `fallback` is the encoding of files that are not Unicode."""
    for bom, codec in _BOMS:
        if data.startswith(bom):
            try:
                return Text(data[len(bom):].decode(codec), codec, bom)
            except UnicodeDecodeError:
                return None
    if b"\0" in data:
        return None
    try:
        return Text(data.decode("utf-8"))
    except UnicodeDecodeError:
        pass
    if _CONTROL.search(data):
        return None
    for codec in ([fallback] if fallback else [_legacy_codec(data)]) + ["latin-1"]:
        try:
            text = data.decode(codec)
            if text.encode(codec) == data:
                return Text(text, codec)
        except UnicodeError:
            continue
    return None


def unix(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def lines_of(text: str) -> list[str]:
    """Lines with their endings. Unlike splitlines(), only at line breaks an editor would show."""
    return _LINE.findall(text)


def newline_of(text: str) -> str:
    """The line ending most lines of the text have."""
    crlf = text.count("\r\n")
    counts = {"\n": text.count("\n") - crlf, "\r\n": crlf, "\r": text.count("\r") - crlf}
    return max(counts, key=lambda k: counts[k]) if any(counts.values()) else "\n"


_SECRET = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----"
    r"|\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"
    r"|\bgh[pousr]_[A-Za-z0-9]{36}"
    r"|\bgithub_pat_[A-Za-z0-9_]{40}"
    r"|\bglpat-[A-Za-z0-9_-]{20}"
    r"|\bsk-(?:ant|proj|svcacct|or)-[A-Za-z0-9_-]{20}"
    r"|\bsk-[A-Za-z0-9]{40}"
    r"|\b[sr]k_live_[A-Za-z0-9]{20}"
    r"|\bxox[abeprs]-[A-Za-z0-9-]{20}"
    r"|\bAIza[A-Za-z0-9_-]{35}"
    r"|\bnpm_[A-Za-z0-9]{36}"
    r"|\bpypi-[A-Za-z0-9_-]{50}"
    r"|\b[0-9]{8,10}:AA[A-Za-z0-9_-]{33}\b"
    r"|_authToken\s*=\s*[A-Za-z0-9]"
)


def secret_line(text: str) -> int | None:
    """The number of the first line that holds something like a key."""
    found = _SECRET.search(text)
    return text.count("\n", 0, found.start()) + 1 if found else None


def tokens(text: str) -> int:
    """About how many tokens the text takes, within a fifth or so. Models count differently."""
    return math.ceil(weigh(text))


def weigh(text: str) -> float:
    """The same without rounding, for sums over many small pieces."""
    ascii_, wide = 0, 0
    if text.isascii():
        ascii_ = len(text)
    else:
        for c in text:
            ascii_ += c < "\x80"
            wide += c >= "\u2e80"
    other = len(text) - ascii_ - wide
    return ascii_ / 3.5 + other / 2.2 + wide * 1.1
