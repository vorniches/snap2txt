// The command line.
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import * as applying from "./apply.js";
import { clipboard } from "./clipboard.js";
import { Rules } from "./ignore.js";
import { find } from "./mentions.js";
import { RULES } from "./prompt.js";
import { parse } from "./reply.js";
import { DEFAULT_OUTPUT, MAGIC, Project, Selection, Trouble, digest, isOutput, realpath } from "./scan.js";
import * as snapshot from "./snapshot.js";
import { Seen } from "./state.js";
import { knownEncoding, tokens } from "./text.js";

const { version } = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));

const GONE = {
  "--il": "Files in .gitignore are skipped without it. Put your own patterns into .snapignore in the project, or use --exclude.",
  "--wl": 'Use --include, for example: snap2txt --include "*.py"',
  "--show-locations": "There are no lists inside the package any more. Put your own patterns into .snapignore in the project.",
};

const OUTPUT_HELP = `  -c, --copy              put it on the clipboard
  -o, --output FILE       write to this file (default: ${DEFAULT_OUTPUT})
      --stdout            print it`;
const ENCODING_HELP = "      --encoding NAME     encoding of files that are not Unicode (default: a guess)";
const HELP = "  -h, --help              show this help";

const HELPS = {
  snap: `usage: snap2txt [options] [paths ...]

Turn a project, or a part of it, into text for a web chat.
Without paths, all files are included.

      --changed           only what changed since the last snapshot
  -i, --include PATTERN   only files like this, such as "*.js"
  -e, --exclude PATTERN   no files like this, such as "tests/"
${OUTPUT_HELP}
      --max-tokens N      leave out the largest files until it fits, such as 30k
      --split N           several messages of at most N tokens each
      --no-rules          leave out how to answer with changes
      --allow-secrets     include files even if they may hold secrets
${ENCODING_HELP}
      --version           show the version
${HELP}

other commands:
  snap2txt get            the files the model asked for in the message you copied
  snap2txt apply          write the changes from the answer you copied to the files
  snap2txt undo           take back the last apply
  snap2txt prompt         print the rules for answers, for the instructions of a chat project

For a folder that is called like a command, write ./get`,
  get: `usage: snap2txt get [options] [message]

Find the files a message asks for and copy their contents.
The message is a file, or - for standard input (default: the clipboard).

${OUTPUT_HELP}
${ENCODING_HELP}
${HELP}`,
  apply: `usage: snap2txt apply [options] [answer]

Write the changes from an answer to the files.
The answer is a file, or - for standard input (default: the clipboard).

  -y, --yes               write without asking
  -n, --dry-run           only show what would change
${ENCODING_HELP}
${HELP}`,
  undo: `usage: snap2txt undo

Take back the last apply. Repeat to go further back.

${HELP}`,
  prompt: `usage: snap2txt prompt [options]

Print the rules for answers.

  -c, --copy              put them on the clipboard
${HELP}`,
};

const flag = (short) => ({ type: "boolean", ...(short && { short }) });
const OUTPUT = { copy: flag("c"), output: { type: "string", short: "o" }, stdout: flag() };
const ENCODING = { encoding: { type: "string" } };
const OPTIONS = {
  snap: {
    changed: flag(), include: { type: "string", short: "i", multiple: true }, exclude: { type: "string", short: "e", multiple: true },
    ...OUTPUT, "max-tokens": { type: "string" }, split: { type: "string" }, "no-rules": flag(), "allow-secrets": flag(),
    ...ENCODING, version: flag(),
  },
  get: { ...OUTPUT, ...ENCODING },
  apply: { yes: flag("y"), "dry-run": flag("n"), ...ENCODING },
  undo: {},
  prompt: { copy: flag("c") },
};
const MOST = { snap: Infinity, get: 1, apply: 1, undo: 0, prompt: 0 };

/** A wrong command line. */
class Usage extends Error {}

const say = (text = "") => void process.stderr.write(text + "\n");
const print = (text) => void process.stdout.write(text);
const number = (n) => n.toLocaleString("en-US");
const count = (n, what) => `${number(n)} ${what}${n === 1 ? "" : "s"}`;

function tokenLimit(name, value) {
  if (value === undefined) return undefined;
  const match = /^(\d+)(k?)$/.exec(value.trim().toLowerCase().replace(/[,_]/g, ""));
  const limit = match ? Number(match[1]) * (match[2] ? 1000 : 1) : 0;
  if (limit < 500) throw new Usage(`--${name}: expected a number of tokens from 500, such as 30000 or 30k`);
  return limit;
}

function options(command, argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { ...OPTIONS[command], help: flag("h") }, allowPositionals: true });
  } catch (e) {
    throw new Usage(e.message);
  }
  const { values, positionals } = parsed;
  if (positionals.length > MOST[command]) throw new Usage(`unexpected: ${positionals.slice(MOST[command]).join(" ")}`);
  if ([values.copy, values.output !== undefined, values.stdout].filter(Boolean).length > 1)
    throw new Usage("--copy, --output and --stdout exclude each other");
  if (values.encoding && !knownEncoding(values.encoding)) throw new Usage(`unknown encoding: ${values.encoding}`);
  return { ...values, positionals };
}

function write(file, text) {
  if (fs.existsSync(file) && !isOutput(file) && fs.statSync(file).size)
    throw new Trouble(`${file} exists and was not made by snap2txt. Choose another name.`);
  try {
    fs.writeFileSync(file, text);
  } catch (e) {
    throw new Trouble(`${file} cannot be written: ${e.message}`);
  }
}

const numbered = (file, i) => {
  const { dir, name, ext } = path.parse(file);
  return path.join(dir, `${name}.${i}${ext}`);
};

/** Send the text where it was asked to go. */
function deliver(parts, args) {
  if (args.stdout) return parts.forEach(print);
  if (args.copy) {
    return parts.forEach((part, i) => {
      clipboard.copy(part);
      if (i + 1 === parts.length) return;
      if (!process.stdin.isTTY) throw new Trouble("Several parts can be copied only in a terminal. Write them to files instead.");
      say(`Part ${i + 1} of ${parts.length} is on the clipboard. Paste it, then press Enter for the next one.`);
      terminalLine();
    });
  }
  const output = args.output ?? DEFAULT_OUTPUT;
  const { dir, name, ext } = path.parse(output);
  // Parts of an earlier, longer snapshot would be uploaded by mistake.
  for (const old of fs.existsSync(dir || ".") ? fs.readdirSync(dir || ".") : []) {
    const part = old.startsWith(name + ".") && old.endsWith(ext) && /^\d+$/.test(old.slice(name.length + 1, old.length - ext.length));
    const target = path.join(dir, old);
    if ((part || (old === name + ext && parts.length > 1)) && isOutput(target)) fs.unlinkSync(target);
  }
  return parts.forEach((part, i) => write(parts.length === 1 ? output : numbered(output, i + 1), part));
}

function where(parts, args) {
  if (args.stdout) return "printed";
  if (args.copy) return "on the clipboard" + (parts.length > 1 ? ` (part ${parts.length} of ${parts.length})` : "");
  const output = args.output ?? DEFAULT_OUTPUT;
  return parts.length === 1 ? `in ${output}` : `in ${numbered(output, 1)} to ${numbered(output, parts.length)}`;
}

function report(files, parts, args) {
  const sent = files.filter((f) => f.text !== undefined);
  say(`${count(sent.length, "file")}, about ${count(parts.reduce((sum, p) => sum + tokens(p), 0), "token")}, ${where(parts, args)}`);
  if (sent.length > 5) {
    const heavy = sent.map((f) => [tokens(f.text), f.path]).sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? 1 : -1)).slice(0, 5);
    say("Largest: " + heavy.map(([weight, file]) => `${file} (${number(weight)})`).join(", "));
  }
  const secrets = files.filter((f) => f.note === "may hold secrets").map((f) => f.path + (f.secretAt ? `:${f.secretAt}` : ""));
  if (secrets.length) {
    say("Held back, may hold secrets: " + secrets.join(", "));
    say("If they are safe to share, add --allow-secrets, or `!name` to .snapignore.");
  }
  const dropped = files.filter((f) => f.note === snapshot.TOO_BIG).map((f) => f.path);
  if (dropped.length) say("Left out to fit: " + dropped.join(", "));
}

function snap(argv) {
  const old = argv.find((arg) => Object.hasOwn(GONE, arg));
  if (old) {
    say(`${old} is gone since version 1.0. ${GONE[old]}`);
    return 2;
  }
  const args = options("snap", argv);
  if (args.version) {
    print(`snap2txt ${version}\n`);
    return 0;
  }
  const maxTokens = tokenLimit("max-tokens", args["max-tokens"]);
  const splitAt = tokenLimit("split", args.split);
  const project = new Project(process.cwd(), { encoding: args.encoding, allowSecrets: args["allow-secrets"] });
  const chosen = new Selection(
    args.positionals.map((p) => project.named(p)),
    args.include ? new Rules(args.include) : null,
    args.exclude ? new Rules(args.exclude) : null,
  );
  let files = project.scan(chosen.paths.filter(Boolean));
  if (args.output) files = files.filter((f) => realpath(path.join(project.root, f.path)) !== realpath(args.output));
  const selected = new Set(files.map((f) => f.path).filter((p) => chosen.has(p)));
  for (const f of files) if (selected.has(f.path)) project.read(f, chosen.paths.includes(f.path));
  const seen = new Seen(project.root);
  const name = path.basename(project.root) || "project";
  const rules = !args["no-rules"];

  let intro, blocks, shown;
  if (args.changed) {
    if (!seen.files) throw new Trouble("There is no snapshot of this folder yet. Run snap2txt without --changed first.");
    const now = new Set(files.map((f) => f.path));
    const isFresh = (f) => !seen.files.has(f.path) || ![null, f.digest].includes(seen.files.get(f.path));
    shown = files.filter((f) => selected.has(f.path) && f.text !== undefined && isFresh(f));
    const gone = [...seen.files.keys()].filter((p) => chosen.has(p) && !now.has(p));
    if (!shown.length && !gone.length) {
      say("Nothing changed since the last snapshot.");
      return 0;
    }
    const what = shown.length
      ? "These files are new or changed since you last saw the project. They replace what you were given before."
      : "The project changed since you last saw it.";
    intro = snapshot.head(name, what + (gone.length ? `\n\nDeleted: ${gone.join(", ")}` : ""));
    blocks = shown.map((f) => snapshot.fenced(f.path, f.text));
    for (const file of gone) seen.files.delete(file);
    if (maxTokens && tokens(snapshot.join(intro, blocks, rules)) > maxTokens)
      throw new Trouble("The changes do not fit into --max-tokens. Use --split, or name the files to send.");
  } else {
    if (!selected.size) throw new Trouble("No files match.");
    [intro, blocks] = snapshot.full(name, files, selected, rules, maxTokens);
    shown = files.filter((f) => selected.has(f.path));
    const known = chosen.partial && seen.files ? seen.files : new Map();
    seen.files = new Map(files.map((f) => [f.path, known.get(f.path) ?? null]));
  }
  for (const f of shown) if (f.text !== undefined) seen.files.set(f.path, f.digest);

  const text = snapshot.join(intro, blocks, rules);
  if (maxTokens && tokens(text) > maxTokens)
    throw new Trouble("Even without any contents this does not fit into --max-tokens. Name fewer files or raise it.");
  const parts = splitAt ? snapshot.split(name, intro, blocks, rules, splitAt) : [text];
  deliver(parts, args);
  seen.save();
  report(shown, parts, args);
  return 0;
}

function message(source) {
  let text;
  try {
    text = source === undefined ? clipboard.paste() : fs.readFileSync(source === "-" ? 0 : source, "utf8");
  } catch (e) {
    if (e instanceof Trouble) throw e;
    throw new Trouble(`${source} cannot be read: ${e.message}`);
  }
  text = text.replace(/^\ufeff/, "");
  if (text.startsWith(MAGIC)) throw new Trouble("This is a snapshot, not a message of the model. Copy its answer first.");
  if (!text.trim()) throw new Trouble("There is no message. Copy the answer of the model first.");
  return text;
}

function get(argv) {
  const args = options("get", argv);
  const text = message(args.positionals[0]);
  const project = new Project(process.cwd(), args);
  const files = new Map(project.files().map((f) => [f.path, f]));
  const [found, unclear] = find(text, [...files.keys()]);
  if (!found.length && !unclear.length) throw new Trouble("The message names no file of this project.");
  const asked = found.map((file) => project.read(files.get(file)));
  const sent = asked.filter((f) => f.text !== undefined);
  const notes = [
    ...asked.filter((f) => f.text === undefined).map((f) => `${f.path}: not included (${f.note})`),
    ...unclear.map(([name, c]) => `${name} could be any of these, name the full path: ${c.join(", ")}`),
  ];
  const intro = snapshot.head(path.basename(project.root) || "project", sent.length ? "The files you asked for." : "About the files you asked for.");
  const out = snapshot.join(intro + (notes.length ? `\n${notes.join("\n")}\n` : ""), sent.map((f) => snapshot.fenced(f.path, f.text)), false);
  args.copy ||= !(args.output || args.stdout);
  deliver([out], args);
  const seen = new Seen(project.root);
  if (seen.files) {
    for (const f of sent) seen.files.set(f.path, f.digest);
    seen.save();
  }
  say(`${count(sent.length, "file")}, about ${count(tokens(out), "token")}, ${where([out], args)}`);
  for (const line of [...sent.map((f) => f.path), ...notes]) say("  " + line);
  return 0;
}

/** What to paste back into the chat when an answer does not fit. */
function feedback(project, problems, malformed) {
  const shareable = new Map(project.files().map((f) => [f.path, f]));
  const shown = [...new Set(problems.map((p) => p.show))]
    .filter((file) => shareable.has(file))
    .map((file) => project.read(shareable.get(file), true))
    .filter((f) => f.text !== undefined);
  return (
    [
      "Your changes were not applied, because of these problems:",
      "",
      ...[...malformed, ...problems.map((p) => p.text)].map((text) => `- ${text}`),
      "",
      ...(shown.length ? ["The current contents:", "", ...shown.map((f) => snapshot.fenced(f.path, f.text))] : []),
      "None of the blocks was applied. Send all blocks of that answer again, with these corrected.",
      ...(malformed.length ? ["", RULES] : []),
    ].join("\n").replace(/\n+$/, "") + "\n"
  );
}

/** A line typed in the terminal, even if standard input is something else. */
function terminalLine() {
  const windows = process.platform === "win32";
  const own = !(windows && process.stdin.isTTY);
  const handle = own ? fs.openSync(windows ? "\\\\.\\CONIN$" : "/dev/tty", "r") : 0;
  try {
    const byte = Buffer.alloc(1);
    const bytes = [];
    while (fs.readSync(handle, byte, 0, 1, null) === 1 && byte[0] !== 10) bytes.push(byte[0]);
    return Buffer.from(bytes).toString("utf8").trim();
  } finally {
    if (own) fs.closeSync(handle);
  }
}

// Replaced in tests.
export const terminal = {
  ask(question) {
    try {
      if (!process.stderr.isTTY && !process.stdin.isTTY) fs.closeSync(fs.openSync(process.platform === "win32" ? "\\\\.\\CONIN$" : "/dev/tty", "r"));
      process.stderr.write(question);
      return /^y(es)?$/i.test(terminalLine());
    } catch {
      throw new Trouble("There is no terminal to ask in. Nothing was written. Add --yes to write without asking.");
    }
  },
};

function show(changes, encoding) {
  const colors = process.stdout.isTTY && !("NO_COLOR" in process.env) ? { "+": "\x1b[32m", "-": "\x1b[31m", "@": "\x1b[36m" } : {};
  for (const change of changes) {
    print(`\n${!change.after ? "delete" : !change.before ? "create" : "change"} ${applying.visible(change.path)}\n`);
    for (const line of applying.diff(change, encoding)) print(colors[line[0]] ? `${colors[line[0]]}${line}\x1b[0m\n` : line + "\n");
  }
}

function apply(argv) {
  const args = options("apply", argv);
  const source = args.positionals[0];
  const { blocks, problems: malformed } = parse(message(source));
  if (!blocks.length && !malformed.length)
    throw new Trouble(
      "There are no changes in this message. Use the copy button of the chat, a selection with the mouse loses the format.\n" +
        "If the model does not know the format, paste the output of: snap2txt prompt",
    );
  const project = new Project(process.cwd(), args);
  const { changes, problems } = applying.plan(project.root, blocks, args.encoding);
  if (problems.length || malformed.length) {
    say("Nothing was written.");
    for (const text of [...malformed, ...problems.map((p) => p.text)]) say("  " + applying.visible(text));
    const text = feedback(project, problems, malformed);
    if (source === undefined && !args["dry-run"]) {
      clipboard.copy(text);
      say("A message for the model is on the clipboard. Paste it into the chat.");
    } else print(text);
    return 1;
  }
  if (!changes.length) {
    say("The files are already like this.");
    return 0;
  }
  show(changes, args.encoding);
  say();
  for (const change of changes)
    for (const warning of change.warnings) say(`Look closely at ${change.path}: ${applying.visible(warning)}`);
  if (args["dry-run"]) return 0;
  if (!args.yes && !terminal.ask(`Write ${count(changes.length, "file")}? [y/N] `)) {
    say("Nothing was written.");
    return 1;
  }
  applying.commit(project.root, changes);
  // The model wrote these lines, so it need not be told about them again.
  const seen = new Seen(project.root);
  if (seen.files) {
    for (const change of changes) {
      if (!change.after) seen.files.delete(change.path);
      else if (!change.before || seen.files.get(change.path) === digest(change.before)) seen.files.set(change.path, digest(change.after));
    }
    seen.save();
  }
  say(`Wrote ${count(changes.length, "file")}. To take it back: snap2txt undo`);
  return 0;
}

function undo(argv) {
  options("undo", argv);
  for (const file of applying.undo(realpath(process.cwd()))) say(`Restored ${file}`);
  return 0;
}

function prompt(argv) {
  if (options("prompt", argv).copy) {
    clipboard.copy(RULES);
    say("The rules are on the clipboard.");
  } else print(RULES);
  return 0;
}

const COMMANDS = { get, apply, undo, prompt };

/** Runs a command and returns the exit code. */
export function main(argv) {
  const command = Object.hasOwn(COMMANDS, argv[0] ?? "") ? argv[0] : "snap";
  const rest = command === "snap" ? argv : argv.slice(1);
  try {
    const end = rest.indexOf("--");
    if ((end < 0 ? rest : rest.slice(0, end)).some((arg) => arg === "-h" || arg === "--help")) {
      print(HELPS[command] + "\n");
      return 0;
    }
    return command === "snap" ? snap(rest) : COMMANDS[command](rest);
  } catch (e) {
    if (!(e instanceof Trouble || e instanceof Usage)) throw e;
    say(e.message);
    return e instanceof Usage ? 2 : 1;
  }
}
