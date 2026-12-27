// Turning blocks into changes of files, writing them all or none, and taking them back.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { unified } from "./diff.js";
import { VCS } from "./ignore.js";
import { Trouble, digest, escapeText, isSecret, lstat, reason } from "./scan.js";
import { stateFolder, writeJson } from "./state.js";
import { EncodeError, Text, bareLine, decode, linesOf, newlineOf } from "./text.js";

const KEEP = 20;
const LEFT_OUT = new RegExp(
  "^\\s*(?:#|//|/\\*|<!--|--|;|\\{/\\*)?\\s*(?:\\.{3}|\\u2026)\\s*(?:\\*/|-->|\\*/\\})?\\s*$" +
    "|(?:\\.{3}|\\u2026).*\\b(?:rest|remain\\w*|existing|unchanged|same)\\b" +
    "|\\brest of (?:the |your )?(?:code|file|function|class)\\b" +
    "|(?<!\\p{L})\\u043e\\u0441\\u0442\\u0430\\u043b\\u044c\\u043d\\p{L}+ (?:\\u043a\\u043e\\u0434|\\u0447\\u0430\\u0441\\u0442)",
  "iu",
);

const same = (a, b) => (a && b ? a.equals(b) : a === b);

/** The path of a block as one inside the project. Throws Trouble when it leads anywhere else. */
export function checkPath(root, given) {
  let file = process.platform !== "win32" && given.includes("\\") && fs.existsSync(path.join(root, given)) ? given : given.replaceAll("\\", "/");
  while (file.startsWith("./")) file = file.slice(2);
  const parts = file.split("/");
  if (!file || /^([/~]|[A-Za-z]:)/.test(file) || parts.some((p) => p === "" || p === "." || p === ".."))
    throw new Trouble("the path has to lead to a file inside the project");
  if (/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(file)) throw new Trouble("the path has invisible characters");
  if (parts.some((p) => VCS.has(p.toLowerCase().replace(/[. ]+$/, "")) || p.toLowerCase().startsWith("git~")))
    throw new Trouble("files of version control are off limits");
  if (process.platform === "win32" && parts.some((p) => /:|[. ]$/.test(p))) throw new Trouble("Windows does not allow this name");
  if (isSecret(file)) throw new Trouble("files that may hold secrets are off limits");
  let here = root;
  for (const [i, part] of parts.entries()) {
    here = path.join(here, part);
    let info;
    try {
      info = lstat(here);
    } catch (e) {
      throw new Trouble(`the path cannot be used: ${reason(e)}`);
    }
    if (!info) break;
    if (info.isSymbolicLink()) throw new Trouble("the path goes through a link");
    if (i < parts.length - 1 && !info.isDirectory()) throw new Trouble(`${parts.slice(0, i + 1).join("/")} is a file, not a folder`);
    if (i === parts.length - 1 && !info.isFile()) throw new Trouble("this is not a file");
  }
  return file;
}

function places(lines, find) {
  const out = [];
  for (let i = 0; i + find.length <= lines.length; i++) if (find.every((line, n) => lines[i + n] === line)) out.push(i);
  return out;
}

/** Swap the lines that match `find`. The line endings of all others stay as they are. */
export function replaceLines(text, find, put) {
  const whole = linesOf(text);
  const bare = whole.map(bareLine);
  let found = places(bare, find);
  // Chats and editors drop spaces at the ends of lines.
  if (!found.length) found = places(bare.map((l) => l.trimEnd()), find.map((l) => l.trimEnd()));
  if (!found.length) {
    const already = put.some((line) => line.trim()) && places(bare, put).length;
    throw new Trouble("the lines after @@find are not in the file" + (already ? ", but the lines after @@replace already are" : ""));
  }
  if (found.length > 1) {
    const shown = found.slice(0, 5).map((p) => p + 1).join(", ");
    throw new Trouble(`the lines after @@find occur ${found.length} times (at lines ${shown}). Quote more lines around them`);
  }
  const [start, end] = [found[0], found[0] + find.length];
  const newline = newlineOf(text);
  const lines = put.map((line) => line + newline);
  if (lines.length) lines[lines.length - 1] = put.at(-1) + whole[end - 1].slice(bare[end - 1].length);
  // The last line goes away, and with it the line break before it.
  else if (end === whole.length && start && whole[end - 1] === bare[end - 1]) whole[start - 1] = bare[start - 1];
  return [...whole.slice(0, start), ...lines, ...whole.slice(end)].join("");
}

function leftOut(lines, old) {
  const known = new Set(old.map((line) => line.trim()));
  return lines.find((line) => LEFT_OUT.test(line) && !known.has(line.trim()))?.trim();
}

/** Work out every change in memory. Nothing is written here. */
export function plan(root, blocks, encoding) {
  const changes = new Map();
  const texts = new Map();
  const problems = [];
  for (const block of blocks) {
    const where = `Block ${block.number}, ${block.op} ${block.path}`;
    const problem = (text, show) => problems.push({ text: `${where}${text}`, show });
    let file;
    try {
      file = checkPath(root, block.path);
    } catch (e) {
      if (!(e instanceof Trouble)) throw e;
      problem(`: ${e.message}.`);
      continue;
    }
    const twin = [...changes.keys()].find((p) => p !== file && p.toLowerCase() === file.toLowerCase());
    if (twin) {
      problem(`: differs from ${twin} only in upper and lower case.`);
      continue;
    }
    if (!changes.has(file)) {
      let before = null;
      let mode = null;
      try {
        const info = lstat(path.join(root, file));
        if (info) [before, mode] = [fs.readFileSync(path.join(root, file)), info.mode & 0o7777];
      } catch (e) {
        problem(`: cannot be read: ${reason(e)}.`);
        continue;
      }
      changes.set(file, { path: file, before, after: before, mode, warnings: [] });
      texts.set(file, before && decode(before, encoding));
    }
    const change = changes.get(file);
    const text = texts.get(file);

    if (block.op === "create" && change.after) {
      if (text?.text !== block.lines.map((line) => line + "\n").join("")) problem(": the file exists already. Use edit or rewrite.", file);
      continue;
    }
    if (block.op !== "create" && !change.after) {
      problem(": there is no such file.");
      continue;
    }
    if (block.op === "delete") {
      change.after = null;
      texts.set(file, null);
      continue;
    }
    if (block.op !== "create" && !text) {
      problem(": this is a binary file.");
      continue;
    }

    let made = text?.text ?? "";
    if (block.op === "edit") {
      const failed = block.pairs.some(([find, put], i) => {
        try {
          made = replaceLines(made, find, put);
        } catch (e) {
          if (!(e instanceof Trouble)) throw e;
          problem(`${block.pairs.length > 1 ? `, change ${i + 1}` : ""}: ${e.message}.`, file);
          return true;
        }
        const missing = leftOut(put, find);
        if (missing) change.warnings.push(`code may be left out: ${missing}`);
        return false;
      });
      if (failed) continue;
    } else {
      const old = linesOf(made);
      const newline = text ? newlineOf(made) : "\n";
      made = block.lines.map((line) => line + newline).join("");
      if (old.length >= 20 && block.lines.length < old.length / 2)
        change.warnings.push(`the file shrinks from ${old.length} to ${block.lines.length} lines`);
      const missing = leftOut(block.lines, old);
      if (missing) change.warnings.push(`code may be left out: ${missing}`);
    }
    const next = new Text(made, text?.codec, text?.bom);
    try {
      change.after = next.encode();
    } catch (e) {
      if (!(e instanceof EncodeError)) throw e;
      problem(`: the file is stored as ${next.codec}, which has no '${e.char}'.`);
      continue;
    }
    texts.set(file, next);
  }
  return { changes: [...changes.values()].filter((c) => !same(c.before, c.after)), problems };
}

/** Control characters written out, so that an answer cannot hide lines in the terminal. */
export const visible = (text) => text.replace(/[\0-\x08\x0a-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u200e\u200f]/g, escapeText);

export function diff(change, encoding) {
  const side = (data) => (data ? decode(data, encoding)?.text : "");
  const [old, now] = [side(change.before), side(change.after)];
  if (old === undefined || now === undefined) return ["(binary file)"];
  return unified(linesOf(old).map(bareLine), linesOf(now).map(bareLine)).map(visible);
}

function put(target, data, mode) {
  const part = path.join(path.dirname(target), `.snap2txt-${randomBytes(6).toString("hex")}`);
  try {
    // Without a mode the system applies its default, as for any new file.
    fs.writeFileSync(part, data, { flag: "wx" });
    if (mode !== null) fs.chmodSync(part, mode);
    files.rename(part, target);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
}

// Replaced in tests to see what happens when writing fails.
export const files = { rename: fs.renameSync };

function read(target) {
  try {
    return fs.readFileSync(target);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}

const saved = (item) => (item.before === null ? null : Buffer.from(item.before, "base64"));

function restore(root, entry) {
  for (const item of entry.files) {
    const target = path.join(root, item.path);
    const before = saved(item);
    if (same(read(target), before)) continue;
    if (!before) fs.unlinkSync(target);
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      put(target, before, item.mode);
    }
  }
  for (const folder of [...entry.folders].sort((a, b) => b.length - a.length)) {
    try {
      fs.rmdirSync(path.join(root, folder));
    } catch {
      // Something else is in there by now.
    }
  }
}

function history(root) {
  const folder = path.join(stateFolder(root), "undo");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const entries = () => fs.readdirSync(folder).filter((name) => name.endsWith(".json")).sort().map((name) => path.join(folder, name));
  return { folder, entries };
}

/** Write all changes. If one fails, those before it are taken back. */
export function commit(root, changes) {
  for (const change of changes) {
    checkPath(root, change.path);
    if (!same(read(path.join(root, change.path)), change.before))
      throw new Trouble(`${change.path} was changed in the meantime. Nothing was written.`);
  }
  const folders = new Set();
  for (const change of changes) {
    if (!change.after) continue;
    const above = change.path.split("/").slice(0, -1);
    above.forEach((_, i) => {
      const folder = above.slice(0, i + 1).join("/");
      if (!fs.existsSync(path.join(root, folder))) folders.add(folder);
    });
  }
  const entry = {
    files: changes.map((c) => ({
      path: c.path, mode: c.mode, before: c.before && c.before.toString("base64"), after: c.after && digest(c.after),
    })),
    folders: [...folders],
  };
  const { folder, entries } = history(root);
  // Written first: if the program is stopped halfway, undo still knows what was there.
  const last = path.basename(entries().at(-1) ?? "0", ".json");
  const now = BigInt(Date.now()) * 1_000_000n;
  const record = path.join(folder, `${now > BigInt(last) ? now : BigInt(last) + 1n}`.padStart(20, "0") + ".json");
  writeJson(record, entry);
  try {
    for (const change of changes) {
      const target = path.join(root, change.path);
      if (!change.after) fs.unlinkSync(target);
      else {
        fs.mkdirSync(path.dirname(target), { recursive: true });
        put(target, change.after, change.mode);
      }
    }
  } catch (e) {
    restore(root, entry);
    fs.unlinkSync(record);
    throw new Trouble(`Could not write: ${e.message}. Nothing was changed.`);
  }
  for (const old of entries().slice(0, -KEEP)) fs.unlinkSync(old);
}

/** Take back the last answer. Returns the paths it touched. */
export function undo(root) {
  const last = history(root).entries().at(-1);
  if (!last) throw new Trouble("There is nothing to undo.");
  const entry = JSON.parse(fs.readFileSync(last, "utf8"));
  const changed = entry.files.filter((item) => {
    checkPath(root, item.path);
    const now = read(path.join(root, item.path));
    return !same(now, saved(item)) && (now && digest(now)) !== item.after;
  });
  if (changed.length)
    throw new Trouble(
      `Changed since the answer was applied: ${changed.map((item) => item.path).join(", ")}. ` +
        "Undo would lose those changes, so nothing was done.",
    );
  restore(root, entry);
  fs.unlinkSync(last);
  return entry.files.map((item) => item.path);
}
