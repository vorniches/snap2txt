# snap2txt

Carry a project into any web chat, and bring the answer back into your files.

```bash
snap2txt --copy     # the project is on the clipboard: paste it into ChatGPT, Claude, Gemini, anything
snap2txt apply      # you copied the answer: its changes go into the files
```

It is made for places where an agent cannot go: a machine that is not yours, a server, a chat subscription without an API, a second opinion from another model. There is no API key, no account, and no model inside. It is plain Python without dependencies.

## Install

```bash
pipx install snap2txt
```

`uv tool install snap2txt` and `pip install snap2txt` work as well. Python 3.9 or newer is needed.

There is a version for Node.js 20 or newer that does the same:

```bash
npx snap2txt --copy
```

## A conversation

**1. Give the model the project, or the part that matters.**

```bash
cd my-app
snap2txt --copy
snap2txt src/auth tests/test_auth.py --copy
```

Without `--copy` the text goes to `project_contents.txt`, ready to upload. The model always gets the names of all files, so it can ask for those it does not have.

**2. It asks for more files.** Copy its message and run:

```bash
snap2txt get
```

The files it named are on the clipboard.

**3. It answers with changes.** Press the copy button under the answer and run:

```bash
snap2txt apply
```

```diff
change src/auth.py
@@ -12,5 +12,5 @@
 def token_for(user):
-    if user:
+    if user and user.active:
         return issue(user)
     return None

Write 1 file? [y/N]
```

If something does not fit, nothing is written, and a message that tells the model what to correct is on the clipboard. Paste it and try again.

**4. You kept working in the meantime.** Send only what changed:

```bash
snap2txt --changed --copy
```

Changes that came from the model are not sent back to it.

**5. You do not like the result.**

```bash
snap2txt undo
```

## Choosing files

| | |
|---|---|
| `snap2txt src docs/api.md` | These files and folders, even if they are ignored |
| `snap2txt -i "*.py" -i "*.sql"` | Only files like this |
| `snap2txt -e "tests/"` | No files like this |
| `.snapignore` | Patterns for this project, in the syntax of `.gitignore` |

Skipped without any setup: everything in `.gitignore`, version control data, dependencies such as `node_modules`, caches, and the output of snap2txt. Lock files, binary files and files over 1 MB are named without their contents.

A line with `!` in `.snapignore` brings something back, for example `!dist/` or `!yarn.lock`. As in git, a file cannot be brought back if its folder is ignored: bring back the folder.

### Secrets

The text goes to somebody else's server, so files such as `.env` or `*.pem`, and files in which something looks like a key, are named without their contents. snap2txt tells you which. It knows the common kinds of keys, not all of them, so look at what you paste.

If a file is safe, put `!name` into `.snapignore`, or add `--allow-secrets` once.

## Fitting into a chat

```bash
snap2txt --max-tokens 30k        # leaves out the largest files until the rest fits
snap2txt --split 30k --copy      # several messages, one after the other
```

Token counts are estimates, usually within a fifth of the real number.

## How apply works

Every snapshot ends with short rules for the model. It explains what it likes, and writes changes as blocks:

```text
@@snap edit src/auth.py
@@find
    if user:
@@replace
    if user and user.active:
@@end
```

There are also `create`, `rewrite` and `delete`. The rules can live in the instructions of a chat project instead: `snap2txt prompt --copy` gives you the text, and `--no-rules` leaves it out of snapshots.

- **No guessing.** The lines to replace have to occur in the file exactly once. Only spaces at line ends may differ.
- **All or nothing.** If one block does not fit or one file cannot be written, no file is changed.
- **Only inside the project.** Never through links, never in `.git`, never in files that may hold secrets. Nothing from an answer is ever run.
- **Files keep their form.** Encoding, line endings and permissions stay.
- **Code left out.** If the model wrote "rest of the code" instead of the code, or a file shrinks a lot, you are told before you confirm.

apply checks that the changes fit, not that they are right. Read the diff.

Use the copy button of the chat. Text selected with the mouse often loses its indentation. Without a clipboard, on a server for example, use a file or standard input: `snap2txt apply answer.txt`, `snap2txt apply -`.

## Coming from 0.2

`--il`, `--wl` and `--show-locations` are gone. Move your patterns to `.snapignore` in the project, and use `--include` in place of the whitelist. See the [changelog](CHANGELOG.md).

## Development

```bash
uv run pytest
```

[tests/cases/apply.json](tests/cases/apply.json) holds answers of models and what has to become of the files. Both versions are tested on it. The Node.js version lies in [node](node), and its tests also compare the two:

```bash
cd node && npm test
```

## License

[MIT](LICENSE)
