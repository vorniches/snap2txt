import os
import re

import pytest

from snap2txt.scan import Project
from snap2txt.text import tokens


def listed(output):
    return output.split("## Files\n\n")[1].split("\n\n")[0].split("\n")


def test_clean_without_any_flags(project, capsys):
    project.write({"src/main.py": "print(1)\n", "lib/main.py": "print(2)\n", "README.md": "# App\n", ".gitignore": "*.log\nout/\n",
                   "a.log": "x", "out/b.txt": "x", "node_modules/x/i.js": "x", "__pycache__/a.pyc": b"\0", ".env": "KEY=hidden",
                   "logo.png": b"\x89PNG\0\0", "yarn.lock": "locked"})
    project.git("init", "-q")
    for _ in range(2):
        assert project.run() == 0
        assert listed(project.output) == [".env (may hold secrets)", ".gitignore *", "README.md *", "logo.png (binary)",
                                          "yarn.lock (generated)", "lib/main.py *", "src/main.py *"]
        assert "### src/main.py\n```python\nprint(1)\n```" in project.output
        assert "### lib/main.py\n```python\nprint(2)\n```" in project.output
        assert "hidden" not in project.output and "locked" not in project.output
    assert "Held back, may hold secrets: .env" in capsys.readouterr().err


PATTERNS = ["*.log", "/top", "docs/*.md", "src/**/gen", "**/deep/x", "a/**", "build/", "!build/keep", "!keep.log", "te?t", "[a-c]1",
            "[!a-c]2", "\\#hash", "\\!bang", "# comment", "trail   ", "sub/dir/", "*.tar.gz", "**", "!/keep/", "foo**bar", "a[", "x\\ "]
PATHS = ["a.log", "keep.log", "top", "x/top", "docs/a.md", "docs/x/a.md", "src/gen", "src/a/b/gen", "deep/x", "q/deep/x", "a/b/c", "a1",
         "d1", "d2", "a2", "build/keep", "build/other", "x/build/f", "test", "tent", "#hash", "!bang", "trail", "sub/dir/f", "z/sub/dir/f",
         "x.tar.gz", "keep/me", "foo1bar", "foo/bar", "deep/y"]


@pytest.mark.parametrize("patterns", [[p] for p in PATTERNS if p not in ("**",)] + [PATTERNS[:18], ["**", "!/keep/", "!/keep/**"],
                                      ["*", "!*/", "!*.md"], ["build/*", "!build/keep"]], ids=str)
def test_same_as_git(project, patterns):
    project.write({p: "x" for p in PATHS if not (os.name == "nt" and p in ("#hash", "!bang"))})
    project.write({".gitignore": "\n".join(patterns) + "\n"})
    project.git("init", "-q")
    import subprocess
    out = subprocess.run(["git", "-c", "core.excludesFile=", "-c", "core.ignoreCase=false", "ls-files", "-z", "-co", "--exclude-standard"],
                         cwd=project.root, capture_output=True, check=True).stdout.decode()
    assert {f.path for f in Project(project.root).files()} == set(filter(None, out.split("\0")))


def test_nested_and_outer_gitignore(project, monkeypatch):
    project.write({".gitignore": "*.tmp\n/app/skip\n", "app/.gitignore": "!b.tmp\nlocal\n", "app/a.tmp": "", "app/b.tmp": "",
                   "app/local": "", "app/skip": "", "app/x/local": "", "app/y.py": ""})
    project.git("init", "-q")
    monkeypatch.chdir(project.root / "app")
    assert [f.path for f in Project(project.root / "app").files()] == [".gitignore", "b.tmp", "y.py"]


def test_snapignore_adds_and_brings_back(project):
    project.write({".gitignore": "dist/\n", ".snapignore": "!dist/\nnotes/\n!prod.env\n!yarn.lock\n", "dist/a.js": "built", "notes/a.md": "x",
                   "prod.env": "MODE=1", "yarn.lock": "locked"})
    project.run()
    for text in ("built", "MODE=1", "locked"):
        assert text in project.output
    assert "notes/a.md" not in project.output


def test_include_and_exclude(project):
    project.write({"src/a.py": "A1", "src/b.js": "B1", "tests/a.py": "T1", "node_modules/m/s.py": "N1", "docs/a.md": "D1"})
    project.run("--include", "*.py", "--include", "docs/", "--exclude", "tests/")
    assert {t for t in ("A1", "B1", "T1", "N1", "D1") if t in project.output} == {"A1", "D1"}
    # The model still learns that the other files exist.
    assert "tests/a.py" in listed(project.output)


def test_paths(project):
    project.write({"src/a.py": "A1", "src/x/b.py": "B1", "srcs/c.py": "C1", "dist/d.js": "D1", ".gitignore": "dist/"})
    project.run("src", "dist/d.js")
    assert {t for t in ("A1", "B1", "C1", "D1") if t in project.output} == {"A1", "B1", "D1"}
    assert project.run("nope") == 1
    assert project.run("..") == 1


def test_naming_a_secret_is_not_enough(project):
    project.write({".env": "KEY=hidden", "a.py": "t = 'ghp_" + "a" * 36 + "'"})
    project.run(".env", "a.py")
    assert "hidden" not in project.output and "ghp_" not in project.output
    project.run(".env", "a.py", "--allow-secrets")
    assert "hidden" in project.output and "ghp_" in project.output


def test_secret_line_is_told(project, capsys):
    project.write({"a.py": "x\ny\nAKIA" + "A" * 16 + "\n", "b.py": "ok"})
    project.run()
    assert "a.py:3" in capsys.readouterr().err


@pytest.mark.skipif(os.name == "nt", reason="needs rights on Windows")
def test_links_are_named_only(project, tmp_path):
    (tmp_path / "private.txt").write_text("private words")
    (project.root / "link.txt").symlink_to(tmp_path / "private.txt")
    project.write({"a.py": "x"})
    project.run()
    assert "link.txt (link)" in project.output and "private words" not in project.output
    project.run("link.txt")
    assert "private words" not in project.output


def test_fence_is_longer_than_those_inside(project):
    project.write({"a.md": "````\n```\nx\n```\n````\n"})
    project.run()
    assert "### a.md\n`````markdown\n````" in project.output


def test_encodings(project):
    project.write({"a.txt": "Привет, мир".encode("cp1251"), "b.txt": "Café".encode("cp1252"), "c.txt": "Zoë".encode("utf-16"),
                   "d.txt": "中文".encode("gbk")})
    project.run()
    assert "Привет, мир" in project.output and "Café" in project.output and "Zoë" in project.output
    project.run("d.txt", "--encoding", "gbk")
    assert "中文" in project.output


def test_max_tokens_drops_the_largest(project, capsys):
    project.write({"big.py": "word " * 4000, "small.py": "small = 1"})
    project.run("--max-tokens", "1500")
    assert tokens(project.output) <= 1500
    assert "big.py (left out to fit --max-tokens)" in project.output and "small = 1" in project.output
    assert "Left out to fit: big.py" in capsys.readouterr().err


def test_split_loses_nothing(project):
    lines = [f"value_{i} = {i}" for i in range(3000)]
    project.write({"big.py": "\n".join(lines) + "\n", "small.py": "small = 1\n"})
    project.run()
    project.run("--split", "4k")
    assert not (project.root / "project_contents.txt").exists()
    parts = sorted(project.root.glob("project_contents.*.txt"), key=lambda p: int(p.name.split(".")[1]))
    texts = [p.read_text("utf-8") for p in parts]
    assert len(texts) > 3 and all(tokens(t) <= 4000 for t in texts)
    assert texts[0].startswith(f"snap2txt snapshot of app\n\nPart 1 of {len(texts)}.")
    assert re.findall(r"^value_\d+ = \d+$", "\n".join(texts), re.M) == lines
    project.run()
    assert not list(project.root.glob("project_contents.*.txt"))


def test_does_not_overwrite_other_files(project):
    project.write({"main.py": "x = 1\n"})
    assert project.run("-o", "main.py") == 1
    assert project.files()["main.py"] == b"x = 1\n"


def test_output_of_the_old_version_is_replaced(project):
    project.write({"a.py": "x", "project_contents.txt": "Project Structure:\na.py\n"})
    assert project.run() == 0
    assert "Project Structure" not in project.output


def test_old_flags_say_what_to_use(project, capsys):
    assert project.run("--wl") == 2
    assert "--include" in capsys.readouterr().err


def test_changed(project, capsys):
    project.write({"a.py": "a1", "b.py": "b1", "c.py": "c1"})
    assert project.run("--changed", "-c") == 1
    project.run("-c")
    project.write({"a.py": "a2", "d.py": "d1"})
    (project.root / "c.py").unlink()
    project.run("--changed", "-c")
    assert "a2" in project.clipboard and "d1" in project.clipboard and "b1" not in project.clipboard
    assert "Deleted: c.py" in project.clipboard
    project.clipboard = "untouched"
    assert project.run("--changed", "-c") == 0
    assert project.clipboard == "untouched"


def test_changed_knows_only_what_was_sent(project):
    project.write({"src/a.py": "a1", "b.py": "b1"})
    project.run("src", "-c")
    project.write({"src/a.py": "a2", "b.py": "b2"})
    project.run("--changed", "-c")
    assert "a2" in project.clipboard and "b2" not in project.clipboard


def test_changed_leaves_out_what_the_model_wrote(project):
    project.write({"a.py": "a1\n", "b.py": "b1\n"})
    project.run("-c")
    project.clipboard = "@@snap edit a.py\n@@find\na1\n@@replace\na2\n@@end\n@@snap create c.py\nc1\n@@end"
    project.run("apply", "-y")
    project.write({"b.py": "b2\n"})
    project.run("--changed", "-c")
    assert "b2" in project.clipboard and "a2" not in project.clipboard and "c1" not in project.clipboard
    project.run("undo")
    project.run("--changed", "-c")
    assert "### a.py" in project.clipboard and "a1" in project.clipboard and "Deleted: c.py" in project.clipboard


def test_get(project, capsys):
    project.write({"src/config.py": "CONF", "a/db.py": "DBA", "b/db.py": "DBB", "main.py": "MAIN", "run": "RUN", ".env": "hidden",
                   "app/[id]/page.tsx": "PAGE", "x.pyc.txt": "NO", "Makefile": "MAKE"})
    project.clipboard = "Please show `config.py`, db.py, the Makefile and app/[id]/page.tsx. Then run it. Also .env, see http://x.io/main.py"
    assert project.run("get") == 0
    got = project.clipboard
    assert {t for t in ("CONF", "DBA", "DBB", "MAIN", "RUN", "PAGE", "MAKE") if t in got} == {"CONF", "PAGE", "MAKE"}
    assert "db.py could be any of these, name the full path: a/db.py, b/db.py" in got
    assert "hidden" not in got and ".env: not included" in got
    project.clipboard = "Show me a/db.py and main.py."
    project.run("get")
    assert "DBA" in project.clipboard and "MAIN" in project.clipboard and "DBB" not in project.clipboard


def test_get_does_not_reach_ignored_files(project):
    project.write({".gitignore": "private.txt\n", "private.txt": "hidden", "a.py": "x"})
    project.clipboard = "Show private.txt"
    assert project.run("get") == 1
    assert "hidden" not in project.clipboard
