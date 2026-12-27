"""The command line."""
from __future__ import annotations

import argparse
import os
import re
import sys
from pathlib import Path

from . import __version__, apply as applying, clipboard, mentions, prompt, reply, snapshot
from .ignore import Rules
from .scan import DEFAULT_OUTPUT, MAGIC, File, Project, Selection, Trouble, digest, is_output
from .state import Seen
from .text import tokens

COMMANDS = ("get", "apply", "undo", "prompt")
_GONE = {
    "--il": "Files in .gitignore are skipped without it. Put your own patterns into .snapignore in the project, or use --exclude.",
    "--wl": 'Use --include, for example: snap2txt --include "*.py"',
    "--show-locations": "There are no lists inside the package any more. Put your own patterns into .snapignore in the project.",
}


def say(text: str = "") -> None:
    print(text, file=sys.stderr)


def count(n: int, what: str) -> str:
    return f"{n:,} {what}{'' if n == 1 else 's'}"


def _positive(value: str) -> int:
    match = re.fullmatch(r"(\d+)(k?)", value.strip().lower().replace(",", "").replace("_", ""))
    number = int(match[1]) * (1000 if match[2] else 1) if match else 0
    if number < 500:
        raise argparse.ArgumentTypeError("expected a number of tokens from 500, such as 30000 or 30k")
    return number


def _output_options(parser: argparse.ArgumentParser) -> None:
    where = parser.add_mutually_exclusive_group()
    where.add_argument("-c", "--copy", action="store_true", help="put it on the clipboard")
    where.add_argument("-o", "--output", metavar="FILE", help=f"write to this file (default: {DEFAULT_OUTPUT})")
    where.add_argument("--stdout", action="store_true", help="print it")


def _reading_options(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--encoding", help="encoding of files that are not Unicode (default: a guess)")


def snap_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        prog="snap2txt", formatter_class=argparse.RawDescriptionHelpFormatter,
        description="Turn a project, or a part of it, into text for a web chat.",
        epilog="""other commands:
  snap2txt get      the files the model asked for in the message you copied
  snap2txt apply    write the changes from the answer you copied to the files
  snap2txt undo     take back the last apply
  snap2txt prompt   print the rules for answers, for the instructions of a chat project

For a folder that is called like a command, write ./get""")
    p.add_argument("paths", nargs="*", help="files and folders to include (default: all)")
    p.add_argument("--changed", action="store_true", help="only what changed since the last snapshot")
    p.add_argument("-i", "--include", action="append", metavar="PATTERN", help='only files like this, such as "*.py"')
    p.add_argument("-e", "--exclude", action="append", metavar="PATTERN", help='no files like this, such as "tests/"')
    _output_options(p)
    p.add_argument("--max-tokens", type=_positive, metavar="N", help="leave out the largest files until it fits, such as 30k")
    p.add_argument("--split", type=_positive, metavar="N", help="several messages of at most N tokens each")
    p.add_argument("--no-rules", action="store_true", help="leave out how to answer with changes")
    p.add_argument("--allow-secrets", action="store_true", help="include files even if they may hold secrets")
    _reading_options(p)
    p.add_argument("--version", action="version", version=f"snap2txt {__version__}")
    return p


def _write(path: Path, text: str) -> None:
    if path.exists() and not is_output(path) and path.stat().st_size:
        raise Trouble(f"{path} exists and was not made by snap2txt. Choose another name.")
    path.write_bytes(text.encode("utf-8"))


def _deliver(parts: list[str], args) -> None:
    """Send the text where it was asked to go."""
    if args.stdout:
        for part in parts:
            sys.stdout.write(part)
    elif args.copy:
        for i, part in enumerate(parts, 1):
            clipboard.copy(part)
            if i < len(parts):
                say(f"Part {i} of {len(parts)} is on the clipboard. Paste it, then press Enter for the next one.")
                if not sys.stdin.isatty():
                    raise Trouble("Several parts can be copied only in a terminal. Write them to files instead.")
                input()
    else:
        output = Path(args.output or DEFAULT_OUTPUT)
        # Parts of an earlier, longer snapshot would be uploaded by mistake.
        for old in output.parent.glob("*"):
            numbered = re.fullmatch(re.escape(output.stem) + r"\.\d+" + re.escape(output.suffix), old.name)
            if (numbered or (old.name == output.name and len(parts) > 1)) and is_output(old):
                old.unlink()
        names = [output] if len(parts) == 1 else [output.with_name(f"{output.stem}.{i}{output.suffix}")
                                                  for i in range(1, len(parts) + 1)]
        for name, part in zip(names, parts):
            _write(name, part)


def _where(parts: list[str], args) -> str:
    if args.stdout:
        return "printed"
    if args.copy:
        return "on the clipboard" + (f" (part {len(parts)} of {len(parts)})" if len(parts) > 1 else "")
    output = Path(args.output or DEFAULT_OUTPUT)
    return f"in {output}" if len(parts) == 1 else f"in {output.stem}.1{output.suffix} to {output.stem}.{len(parts)}{output.suffix}"


def _report(files: list[File], parts: list[str], args) -> None:
    sent = [f for f in files if f.text is not None]
    total = sum(map(tokens, parts))
    say(f"{count(len(sent), 'file')}, about {count(total, 'token')}, {_where(parts, args)}")
    heavy = sorted(((tokens(f.text), f.path) for f in sent), reverse=True)[:5]
    if len(sent) > 5:
        say("Largest: " + ", ".join(f"{path} ({weight:,})" for weight, path in heavy))
    secrets = [f.path + (f":{f.secret_at}" if f.secret_at else "") for f in files if f.note == "may hold secrets"]
    if secrets:
        say("Held back, may hold secrets: " + ", ".join(secrets))
        say("If they are safe to share, add --allow-secrets, or `!name` to .snapignore.")
    dropped = [f.path for f in files if f.note == snapshot.TOO_BIG]
    if dropped:
        say("Left out to fit: " + ", ".join(dropped))


def snap(argv: list[str]) -> int:
    for flag in argv:
        if flag in _GONE:
            say(f"{flag} is gone since version 1.0. {_GONE[flag]}")
            return 2
    args = snap_parser().parse_args(argv)
    project = Project(Path.cwd(), args.encoding, args.allow_secrets)
    chosen = Selection([project.named(p) for p in args.paths],
                       Rules(args.include) if args.include else None, Rules(args.exclude) if args.exclude else None)
    files = project.scan([p for p in chosen.paths if p])
    if args.output:
        own = os.path.realpath(args.output)
        files = [f for f in files if os.path.realpath(project.root / f.path) != own]
    selected = {f.path for f in files if f.path in chosen}
    for f in files:
        if f.path in selected:
            project.read(f, named=f.path in chosen.paths)
    seen, name, rules = Seen(project.root), project.root.name or "project", not args.no_rules

    if args.changed:
        if seen.files is None:
            raise Trouble("There is no snapshot of this folder yet. Run snap2txt without --changed first.")
        now = {f.path for f in files}
        fresh = [f for f in files if f.path in selected and f.text is not None
                 and (f.path not in seen.files or seen.files[f.path] not in (None, f.digest))]
        gone = [p for p in seen.files if p in chosen and p not in now]
        if not fresh and not gone:
            say("Nothing changed since the last snapshot.")
            return 0
        what = ("These files are new or changed since you last saw the project. They replace what you were given before."
                if fresh else "The project changed since you last saw it.")
        intro = snapshot.head(name, what + (f"\n\nDeleted: {', '.join(gone)}" if gone else ""))
        blocks = [snapshot.fenced(f.path, f.text) for f in fresh]
        shown = fresh
        for path in gone:
            del seen.files[path]
        if args.max_tokens:
            weights = {f.path: tokens(b) for f, b in zip(fresh, blocks)}
            if sum(weights.values()) + tokens(intro) + tokens(prompt.RULES) * rules > args.max_tokens:
                raise Trouble("The changes do not fit into --max-tokens. Use --split, or name the files to send.")
    else:
        if not selected:
            raise Trouble("No files match.")
        intro, blocks = snapshot.full(name, files, selected, rules, args.max_tokens)
        shown = [f for f in files if f.path in selected]
        known = seen.files if chosen.partial and seen.files else {}
        seen.files = {f.path: known.get(f.path) for f in files}
    seen.files.update({f.path: f.digest for f in shown if f.text is not None})

    text = snapshot.join(intro, blocks, rules)
    if args.max_tokens and tokens(text) > args.max_tokens:
        raise Trouble("Even without any contents this does not fit into --max-tokens. Name fewer files or raise it.")
    parts = snapshot.split(name, intro, blocks, rules, args.split) if args.split else [text]
    _deliver(parts, args)
    seen.save()
    _report(shown, parts, args)
    return 0


def _message(source: str | None) -> str:
    if source is None:
        text = clipboard.paste()
    elif source == "-":
        text = sys.stdin.buffer.read().decode("utf-8", errors="replace")
    else:
        try:
            text = Path(source).read_bytes().decode("utf-8-sig", errors="replace")
        except OSError as e:
            raise Trouble(f"{source} cannot be read: {e.strerror}") from None
    if text.lstrip("\ufeff").startswith(MAGIC):
        raise Trouble("This is a snapshot, not a message of the model. Copy its answer first.")
    if not text.strip():
        raise Trouble("There is no message. Copy the answer of the model first.")
    return text


def get(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="snap2txt get", description="Find the files a message asks for and copy their contents.")
    p.add_argument("message", nargs="?", help="file with the message, or - for standard input (default: the clipboard)")
    _output_options(p)
    _reading_options(p)
    args = p.parse_args(argv)
    message = _message(args.message)
    project = Project(Path.cwd(), args.encoding)
    files = {f.path: f for f in project.files()}
    found, unclear = mentions.find(message, list(files))
    if not found and not unclear:
        raise Trouble("The message names no file of this project.")
    asked = [project.read(files[path]) for path in found]
    sent = [f for f in asked if f.text is not None]
    notes = [f"{f.path}: not included ({f.note})" for f in asked if f.text is None]
    notes += [f"{name} could be any of these, name the full path: {', '.join(c)}" for name, c in unclear.items()]
    intro = snapshot.head(project.root.name or "project", "The files you asked for." if sent else "About the files you asked for.")
    text = snapshot.join(intro + ("\n" + "\n".join(notes) + "\n" if notes else ""),
                         [snapshot.fenced(f.path, f.text) for f in sent], False)
    args.copy = args.copy or not (args.output or args.stdout)
    _deliver([text], args)
    seen = Seen(project.root)
    if seen.files is not None:
        seen.files.update({f.path: f.digest for f in sent})
        seen.save()
    say(f"{count(len(sent), 'file')}, about {count(tokens(text), 'token')}, {_where([text], args)}")
    for line in [f.path for f in sent] + notes:
        say("  " + line)
    return 0


def _feedback(project: Project, problems: list[applying.Problem], malformed: list[str]) -> str:
    """What to paste back into the chat when an answer does not fit."""
    lines = ["Your changes were not applied, because of these problems:", ""]
    lines += [f"- {p}" for p in malformed + [p.text for p in problems]]
    shareable = {f.path: f for f in project.files()}
    paths = dict.fromkeys(p.show for p in problems if p.show in shareable)
    shown = [f for f in (project.read(shareable[path], named=True) for path in paths) if f.text is not None]
    if shown:
        lines += ["", "The current contents:", ""] + [snapshot.fenced(f.path, f.text) for f in shown]
    lines += ([] if shown else [""]) + ["None of the blocks was applied. Send all blocks of that answer again, with these corrected."]
    if malformed:
        lines += ["", prompt.RULES]
    return "\n".join(lines).rstrip("\n") + "\n"


def _ask(question: str, from_stdin: bool) -> bool:
    try:
        if from_stdin or not sys.stdin.isatty():
            with open("CONIN$" if os.name == "nt" else "/dev/tty", encoding="utf-8") as terminal:
                sys.stderr.write(question)
                sys.stderr.flush()
                answer = terminal.readline()
        else:
            sys.stderr.write(question)
            sys.stderr.flush()
            answer = sys.stdin.readline()
    except OSError:
        raise Trouble("There is no terminal to ask in. Nothing was written. Add --yes to write without asking.") from None
    return answer.strip().lower() in ("y", "yes")


def _show(changes: list[applying.Change], encoding: str | None) -> None:
    color = sys.stdout.isatty() and "NO_COLOR" not in os.environ
    paint = {"+": "\033[32m", "-": "\033[31m", "@": "\033[36m"} if color else {}
    for change in changes:
        what = "delete" if change.after is None else "create" if change.before is None else "change"
        print(f"\n{what} {applying.visible(change.path)}")
        for line in applying.diff(change, encoding):
            start = paint.get(line[:1], "")
            print(start + line + ("\033[0m" if start else ""))
    sys.stdout.flush()


def apply(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="snap2txt apply", description="Write the changes from an answer to the files.")
    p.add_argument("answer", nargs="?", help="file with the answer, or - for standard input (default: the clipboard)")
    p.add_argument("-y", "--yes", action="store_true", help="write without asking")
    p.add_argument("-n", "--dry-run", action="store_true", help="only show what would change")
    _reading_options(p)
    args = p.parse_args(argv)
    blocks, malformed = reply.parse(_message(args.answer))
    if not blocks and not malformed:
        raise Trouble("There are no changes in this message. Use the copy button of the chat, a selection with the mouse "
                      "loses the format.\nIf the model does not know the format, paste the output of: snap2txt prompt")
    project = Project(Path.cwd(), args.encoding)
    changes, problems = applying.plan(project.root, blocks, args.encoding)
    if problems or malformed:
        say("Nothing was written.")
        for text in malformed + [p.text for p in problems]:
            say("  " + applying.visible(text))
        feedback = _feedback(project, problems, malformed)
        if args.answer is None and not args.dry_run:
            clipboard.copy(feedback)
            say("A message for the model is on the clipboard. Paste it into the chat.")
        else:
            print(feedback, end="")
        return 1
    if not changes:
        say("The files are already like this.")
        return 0
    _show(changes, args.encoding)
    say()
    for change in changes:
        for warning in change.warnings:
            say(f"Look closely at {change.path}: {applying.visible(warning)}")
    if args.dry_run:
        return 0
    if not args.yes and not _ask(f"Write {count(len(changes), 'file')}? [y/N] ", args.answer == "-"):
        say("Nothing was written.")
        return 1
    applying.commit(project.root, changes)
    # The model wrote these lines, so it need not be told about them again.
    seen = Seen(project.root)
    if seen.files is not None:
        for change in changes:
            if change.after is None:
                seen.files.pop(change.path, None)
            elif change.before is None or seen.files.get(change.path):
                known = change.before is None or seen.files[change.path] == digest(change.before)
                if known:
                    seen.files[change.path] = digest(change.after)
        seen.save()
    say(f"Wrote {count(len(changes), 'file')}. To take it back: snap2txt undo")
    return 0


def undo(argv: list[str]) -> int:
    argparse.ArgumentParser(prog="snap2txt undo", description="Take back the last apply. Repeat to go further back.").parse_args(argv)
    for path in applying.undo(Path(os.path.realpath(Path.cwd()))):
        say(f"Restored {path}")
    return 0


def show_prompt(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="snap2txt prompt", description="Print the rules for answers.")
    p.add_argument("-c", "--copy", action="store_true", help="put them on the clipboard")
    if p.parse_args(argv).copy:
        clipboard.copy(prompt.RULES)
        say("The rules are on the clipboard.")
    else:
        sys.stdout.write(prompt.RULES)
    return 0


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    try:
        if argv and argv[0] in COMMANDS:
            return {"get": get, "apply": apply, "undo": undo, "prompt": show_prompt}[argv[0]](argv[1:])
        return snap(argv)
    except Trouble as e:
        say(str(e))
        return 1
    except KeyboardInterrupt:
        say("\nStopped.")
        return 130
