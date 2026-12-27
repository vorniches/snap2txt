import json
import os
import stat
from pathlib import Path

import pytest

from snap2txt import apply as applying

CASES = json.loads((Path(__file__).parent / "cases" / "apply.json").read_text("utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_case(project, case):
    project.write(case["files"])
    before = project.files()
    project.clipboard = case["answer"]
    code = project.run("apply", "--yes")
    if "after" in case:
        assert code == 0
        assert project.files() == {k: v.encode() for k, v in case["after"].items()}
        if project.files() != before:
            assert project.run("undo") == 0
            assert project.files() == before
    else:
        assert code == 1
        assert case["problem"] in project.clipboard
        assert "Send all blocks of that answer again" in project.clipboard
        assert project.files() == before


EDIT = "@@snap edit a.py\n@@find\nold\n@@replace\nnew\n@@end\n"


def test_feedback_shows_the_file_but_never_a_hidden_one(project):
    project.write({"a.py": "current = 1\n", "b.log": "hidden line\n", "c.py": "k = 'ghp_" + "a" * 36 + "'\n", ".gitignore": "*.log\n"})
    project.clipboard = EDIT + EDIT.replace("a.py", "b.log") + EDIT.replace("a.py", "c.py")
    assert project.run("apply", "-y") == 1
    assert "current = 1" in project.clipboard
    assert "hidden line" not in project.clipboard
    assert "ghp_" not in project.clipboard


def test_asks_before_writing(project, monkeypatch):
    project.write({"a.py": "old\n"})
    project.clipboard = EDIT
    monkeypatch.setattr("snap2txt.cli._ask", lambda *a: False)
    assert project.run("apply") == 1
    assert project.files()["a.py"] == b"old\n"
    monkeypatch.setattr("snap2txt.cli._ask", lambda *a: True)
    assert project.run("apply") == 0
    assert project.files()["a.py"] == b"new\n"


def test_dry_run_writes_nothing(project, capsys):
    project.write({"a.py": "old\n"})
    project.clipboard = EDIT
    assert project.run("apply", "--dry-run") == 0
    assert "+new" in capsys.readouterr().out
    assert project.files()["a.py"] == b"old\n"


def test_answer_from_a_file(project, tmp_path):
    project.write({"a.py": "old\n"})
    (tmp_path / "answer.txt").write_text(EDIT)
    assert project.run("apply", str(tmp_path / "answer.txt"), "-y") == 0
    assert project.files()["a.py"] == b"new\n"


def test_no_blocks_leaves_the_clipboard_alone(project):
    project.clipboard = "Just change old to new."
    assert project.run("apply", "-y") == 1
    assert project.clipboard == "Just change old to new."


def test_a_snapshot_is_not_an_answer(project, capsys):
    project.write({"a.py": "old\n"})
    project.run("--copy")
    assert project.run("apply", "-y") == 1
    assert "This is a snapshot" in capsys.readouterr().err


@pytest.mark.parametrize("codec, line", [("cp1251", "Привет, мир"), ("cp1252", "Café à la crème"), ("utf-8-sig", "Zoë"),
                                         ("utf-16", "Zoë")])
def test_encoding_stays(project, codec, line):
    project.write({"a.txt": f"{line}\nold\n".encode(codec)})
    project.clipboard = EDIT.replace("a.py", "a.txt")
    assert project.run("apply", "-y") == 0
    assert project.files()["a.txt"] == f"{line}\nnew\n".encode(codec)


def test_character_the_encoding_does_not_have(project):
    project.write({"a.txt": "Привет, мир\nold\n".encode("cp1251")})
    project.clipboard = EDIT.replace("a.py", "a.txt").replace("new", "\u4e2d")
    assert project.run("apply", "-y") == 1
    assert "stored as cp1251" in project.clipboard


@pytest.mark.skipif(os.name == "nt", reason="needs rights on Windows")
def test_links_are_not_followed(project, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    (outside / "a.py").write_text("old\n")
    (project.root / "link").symlink_to(outside)
    (project.root / "a.py").symlink_to(outside / "a.py")
    for answer in (EDIT, EDIT.replace("a.py", "link/a.py"), "@@snap create link/b.py\nx\n@@end"):
        project.clipboard = answer
        assert project.run("apply", "-y") == 1
    assert [p.name for p in outside.iterdir()] == ["a.py"]
    assert (outside / "a.py").read_text() == "old\n"


@pytest.mark.skipif(os.name == "nt", reason="no such modes on Windows")
def test_mode_stays(project):
    project.write({"a.py": "old\n"})
    (project.root / "a.py").chmod(0o755)
    project.clipboard = EDIT
    project.run("apply", "-y")
    assert stat.S_IMODE((project.root / "a.py").stat().st_mode) == 0o755
    project.clipboard = "@@snap delete a.py\n@@end"
    project.run("apply", "-y")
    project.run("undo")
    assert stat.S_IMODE((project.root / "a.py").stat().st_mode) == 0o755


@pytest.mark.parametrize("error", [OSError("disk full"), KeyboardInterrupt()])
def test_a_failure_halfway_takes_everything_back(project, monkeypatch, error):
    project.write({"a.py": "old\n", "b.py": "old\n"})
    before = project.files()
    project.clipboard = EDIT + "@@snap create new/c.py\nx\n@@end\n" + EDIT.replace("a.py", "b.py")
    put, calls = applying._put, []

    def failing(target, data, mode):
        calls.append(target.name)
        if len(calls) == 3:
            raise error
        put(target, data, mode)

    monkeypatch.setattr(applying, "_put", failing)
    assert project.run("apply", "-y") != 0
    assert calls[:3] == ["a.py", "c.py", "b.py"]
    assert project.files() == before
    assert not (project.root / "new").exists()
    assert project.run("undo") == 1


def test_undo_after_the_program_was_killed_halfway(project, monkeypatch):
    project.write({"a.py": "old\n", "b.py": "old\n"})
    before = project.files()
    project.clipboard = EDIT + EDIT.replace("a.py", "b.py")
    assert project.run("apply", "-y") == 0
    # As if the second file had not been reached.
    project.write({"b.py": "old\n"})
    assert project.run("undo") == 0
    assert project.files() == before


def test_undo_keeps_later_work(project, capsys):
    project.write({"a.py": "old\n"})
    project.clipboard = EDIT
    project.run("apply", "-y")
    project.write({"a.py": "mine\n"})
    assert project.run("undo") == 1
    assert "a.py" in capsys.readouterr().err
    assert project.files()["a.py"] == b"mine\n"


def test_undo_goes_back_step_by_step(project):
    project.write({"a.py": "1\n"})
    for old, new in ("12", "23"):
        project.clipboard = f"@@snap edit a.py\n@@find\n{old}\n@@replace\n{new}\n@@end"
        project.run("apply", "-y")
    project.run("undo")
    assert project.files()["a.py"] == b"2\n"
    project.run("undo")
    assert project.files()["a.py"] == b"1\n"
    assert project.run("undo") == 1


def test_file_changed_while_asking(project, monkeypatch):
    project.write({"a.py": "old\n"})
    project.clipboard = EDIT

    def ask(*_):
        project.write({"a.py": "old\nmine\n"})
        return True

    monkeypatch.setattr("snap2txt.cli._ask", ask)
    assert project.run("apply") == 1
    assert project.files()["a.py"] == b"old\nmine\n"


@pytest.mark.parametrize("lines, warned", [
    (["a = 1", "# ... rest of the code"], True), (["..."], True), (["// ... existing code ..."], True),
    (["# остальной код без изменений"], True), (["def f(): ..."], False), (["print('...')"], False), (["x"] * 12, False),
])
def test_warns_about_code_left_out(project, capsys, lines, warned):
    project.write({"a.py": "line\n" * 19})
    project.clipboard = "@@snap rewrite a.py\n" + "\n".join(lines) + "\n@@end"
    project.run("apply", "-n")
    assert ("may be left out" in capsys.readouterr().err) == warned


def test_warns_about_a_shrinking_file(project, capsys):
    project.write({"a.py": "line\n" * 100})
    project.clipboard = "@@snap rewrite a.py\nline\n@@end"
    project.run("apply", "-n")
    assert "shrinks from 100 to 1 lines" in capsys.readouterr().err


def test_diff_shows_control_characters(project, capsys):
    project.write({"a.py": "old\n"})
    project.clipboard = EDIT.replace("new", "evil()\x1b[2K\rharmless \u202e")
    project.run("apply", "-n")
    out = capsys.readouterr().out
    assert "\x1b" not in out and "\u202e" not in out and "evil()\\x1b[2K" in out
