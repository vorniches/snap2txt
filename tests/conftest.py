import subprocess

import pytest

from snap2txt import cli, clipboard


@pytest.fixture
def project(tmp_path, monkeypatch):
    """An empty project with a clipboard and a memory of its own."""
    root = tmp_path / "app"
    root.mkdir()
    monkeypatch.chdir(root)
    monkeypatch.setenv("SNAP2TXT_STATE", str(tmp_path / "state"))
    board = {"text": ""}
    monkeypatch.setattr(clipboard, "copy", lambda text: board.update(text=text))
    monkeypatch.setattr(clipboard, "paste", lambda: board["text"])
    return Project(root, board)


class Project:
    def __init__(self, root, board):
        self.root, self.board = root, board

    def write(self, files):
        for path, data in files.items():
            target = self.root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data if isinstance(data, bytes) else data.encode("utf-8"))

    def files(self):
        return {p.relative_to(self.root).as_posix(): p.read_bytes()
                for p in self.root.rglob("*") if p.is_file() and ".git" not in p.parts}

    def run(self, *argv):
        return cli.main(list(argv))

    def git(self, *argv):
        subprocess.run(["git", "-c", "core.excludesFile=", *argv], cwd=self.root, check=True, capture_output=True)

    @property
    def output(self):
        return (self.root / "project_contents.txt").read_text("utf-8")

    @property
    def clipboard(self):
        return self.board["text"]

    @clipboard.setter
    def clipboard(self, text):
        self.board["text"] = text
