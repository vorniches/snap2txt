# Changelog

## 1.0.0

snap2txt now covers the whole way: from the project into the chat, and from the answer back into the files.

### New

- `snap2txt apply` writes the changes from an answer you copied. It shows a diff, asks first, and writes everything or nothing. `snap2txt undo` takes it back.
- `snap2txt --changed` sends only what changed since the last snapshot.
- `snap2txt get` copies the files the model asked for.
- `snap2txt src tests/test_a.py` takes parts of a project, `--include` and `--exclude` take patterns.
- `--copy` and `--stdout` next to writing a file.
- `--max-tokens` leaves out the largest files until the rest fits, `--split` makes several messages.

### Changed

- `.gitignore` is respected without any flags. Version control data, dependencies, caches and earlier output are skipped.
- Files that may hold secrets, binary files and lock files are named without their contents.
- Contents are headed by the full path of a file instead of its name.
- Files in other encodings than UTF-8 are read. `--encoding` helps if the guess is wrong.
- Python 3.9 or newer is needed.

### Removed

- `--il`, `--wl` and `--show-locations`. The lists lay inside the installed package and were shared by all projects. Use `.snapignore` in the project, `--include` and `--exclude`.

### Thanks

- [@exdeon](https://github.com/exdeon) and [@KortMentol](https://github.com/KortMentol) for reading files in other encodings, and [@Asdfds1](https://github.com/Asdfds1) for reporting it.
- [@vadim-geraschenko](https://github.com/vadim-geraschenko) for lists that belong to the project.
