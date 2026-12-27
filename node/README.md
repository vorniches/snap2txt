# snap2txt

Carry a project into any web chat, and bring the answer back into your files.

```bash
npx snap2txt --copy     # the project is on the clipboard: paste it into ChatGPT, Claude, Gemini, anything
npx snap2txt apply      # you copied the answer: its changes go into the files
```

There is no API key, no account, and no model inside. It is plain JavaScript without dependencies, for Node.js 20 or newer.

| | |
|---|---|
| `snap2txt [paths]` | The project, or parts of it, as text. `.gitignore` is respected, secrets stay out |
| `snap2txt --changed` | Only what changed since the last snapshot |
| `snap2txt get` | The files the model asked for in the message you copied |
| `snap2txt apply` | Shows a diff of the changes in the answer, asks, and writes all or none |
| `snap2txt undo` | Takes back the last apply |

To have it at hand without `npx`:

```bash
npm install -g snap2txt
```

The [full guide](https://github.com/vorniches/snap2txt#readme) covers choosing files, secrets, token limits and the format of answers. There is also a [Python version](https://pypi.org/project/snap2txt/) that gives the same results.

## License

MIT
