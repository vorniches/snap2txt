// The files of a project: which are shown, and which of them may leave with their contents.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { GENERATED_RULES, NOISE_RULES, SECRET_RULES, VCS, Rules } from "./ignore.js";
import { decode, secretLine, unix } from "./text.js";

export const MAGIC = "snap2txt snapshot";
export const DEFAULT_OUTPUT = "project_contents.txt";
const MAX_BYTES = 1_000_000;

/** Something the person has to know or decide. Printed without a stack. */
export class Trouble extends Error {}

export const digest = (data) => createHash("sha256").update(data).digest("hex");
export const isSecret = (file) => SECRET_RULES.covers(file);
export const reason = (e) => e.code ?? e.message;

export function lstat(target) {
  try {
    return fs.lstatSync(target);
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return null;
    throw e;
  }
}

export function realpath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function rulesOf(file) {
  try {
    return new Rules(fs.readFileSync(file, "utf8").split(/\r\n|\r|\n/));
  } catch {
    return null;
  }
}

/** Whether a file was written by snap2txt. */
export function isOutput(file) {
  let handle;
  try {
    handle = fs.openSync(file, "r");
    const buffer = Buffer.alloc(MAGIC.length);
    const head = buffer.toString("utf8", 0, fs.readSync(handle, buffer, 0, buffer.length, 0));
    return head === MAGIC || (path.basename(file) === DEFAULT_OUTPUT && head === "Project Structure");
  } catch {
    return false;
  } finally {
    if (handle !== undefined) fs.closeSync(handle);
  }
}

/** Which of the files were asked for. */
export class Selection {
  constructor(paths = [], include = null, exclude = null) {
    Object.assign(this, { paths, include, exclude });
  }

  has(file) {
    return (
      (!this.paths.length || this.paths.some((p) => p === "" || p === file || file.startsWith(p + "/"))) &&
      (!this.include || this.include.covers(file)) &&
      (!this.exclude || !this.exclude.covers(file))
    );
  }

  get partial() {
    return Boolean(this.paths.length || this.include || this.exclude);
  }
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Files of a folder come before its subfolders. */
function inOrder(a, b) {
  const [x, y] = [a.path.split("/"), b.path.split("/")];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const folders = Number(i < x.length - 1) - Number(i < y.length - 1);
    const order = folders || compare(x[i], y[i]);
    if (order) return order;
  }
  return x.length - y.length;
}

export class Project {
  constructor(root, { encoding, allowSecrets = false } = {}) {
    this.root = realpath(root);
    this.encoding = encoding;
    this.allowSecrets = allowSecrets;
    let top = this.root;
    for (let folder = this.root; ; folder = path.dirname(folder)) {
      if (fs.existsSync(path.join(folder, ".git"))) {
        top = folder;
        break;
      }
      if (folder === path.dirname(folder)) break;
    }
    const between = path.relative(top, this.root).split(path.sep).filter(Boolean);
    this.offset = between.map((part) => part + "/").join("");
    // Rules of git by the folder they lie in, relative to the top of the repository.
    this.git = [];
    const exclude = rulesOf(path.join(top, ".git", "info", "exclude"));
    if (exclude) this.git.push(["", exclude]);
    for (let i = 0; i < between.length; i++) this.addGitignore(path.join(top, ...between.slice(0, i)), between.slice(0, i).join("/"));
    this.own = rulesOf(path.join(this.root, ".snapignore")) ?? new Rules([]);
  }

  addGitignore(folder, base) {
    const rules = rulesOf(path.join(folder, ".gitignore"));
    if (rules) this.git.push([base ? base.replace(/\/$/, "") + "/" : "", rules]);
    return Boolean(rules);
  }

  ignored(file, isDir) {
    const own = this.own.match(file, isDir);
    if (own !== null) return own;
    const full = this.offset + file;
    for (let i = this.git.length - 1; i >= 0; i--) {
      const [base, rules] = this.git[i];
      const found = full.startsWith(base) ? rules.match(full.slice(base.length), isDir) : null;
      if (found !== null) return found;
    }
    return Boolean(NOISE_RULES.match(file, isDir));
  }

  /** Every file that is not ignored, below `start`. */
  files(start = "") {
    const out = [];
    const parts = start ? start.split("/") : [];
    const pushed = parts.filter((_, i) => {
      const above = parts.slice(0, i).join("/");
      return this.addGitignore(path.join(this.root, above), this.offset + above);
    }).length;
    this.walk(path.join(this.root, start), start, out);
    this.git.length -= pushed;
    return out;
  }

  walk(folder, base, out) {
    const pushed = this.addGitignore(folder, this.offset + base);
    let entries = [];
    try {
      entries = fs.readdirSync(folder, { withFileTypes: true });
    } catch {
      // A folder that cannot be read has nothing to show.
    }
    entries.sort((a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || compare(a.name, b.name));
    for (const entry of entries) {
      const file = base ? `${base}/${entry.name}` : entry.name;
      if (VCS.has(entry.name) || this.ignored(file, entry.isDirectory())) continue;
      const target = path.join(folder, entry.name);
      if (entry.isDirectory()) this.walk(target, file, out);
      // A line break in a name could pass for text of the snapshot.
      else if (/[\p{C}\p{Z}\ufffd]/u.test(file.replaceAll(" ", ""))) out.push({ path: escapeText(file), note: "unusual name" });
      else if (entry.isSymbolicLink()) out.push({ path: file, note: "link" });
      else if (entry.isFile() && !isOutput(target)) out.push({ path: file });
    }
    if (pushed) this.git.pop();
  }

  /** A path from the command line, relative to the project. */
  named(given) {
    const resolved = path.resolve(given);
    const absolute = path.join(realpath(path.dirname(resolved)), path.basename(resolved));
    const relative = path.relative(this.root, absolute);
    if (!relative || realpath(absolute) === this.root) return "";
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
      throw new Trouble(`${given} is outside of this folder. Run snap2txt in the folder of the project.`);
    if (!lstat(absolute)) throw new Trouble(`${given} does not exist.`);
    const parts = relative.split(path.sep);
    if (parts.some((part) => VCS.has(part))) throw new Trouble(`${given} belongs to version control and is never included.`);
    return parts.join("/");
  }

  /** All files that are not ignored, and those named in `paths` even if they are. */
  scan(paths) {
    const files = new Map(this.files().map((f) => [f.path, f]));
    for (const file of paths) {
      const info = lstat(path.join(this.root, file));
      if (info?.isDirectory()) {
        if (![...files.keys()].some((p) => p.startsWith(file + "/"))) for (const f of this.files(file)) files.set(f.path, f);
      } else if (!files.has(file)) files.set(file, info?.isSymbolicLink() ? { path: file, note: "link" } : { path: file });
    }
    return [...files.values()].sort(inOrder);
  }

  /** Fill in the contents, or the reason there are none. `named` files are taken at any size. */
  read(file, named = false) {
    if (file.note) return file;
    const target = path.join(this.root, file.path);
    const kept = this.own.match(file.path) === false;
    const hold = (note, more) => Object.assign(file, { note }, more);
    if (SECRET_RULES.match(file.path) && !kept && !this.allowSecrets) return hold("may hold secrets");
    if (GENERATED_RULES.match(file.path) && !kept && !named) return hold("generated");
    let data;
    try {
      const info = fs.lstatSync(target);
      if (!info.isFile()) return hold("not a regular file");
      if (info.size > MAX_BYTES && !kept && !named) return hold(`${(info.size / 1e6).toFixed(1)} MB`);
      data = fs.readFileSync(target);
    } catch (e) {
      return hold(`cannot be read: ${reason(e)}`);
    }
    const found = decode(data, this.encoding);
    if (!found) return hold("binary");
    const text = unix(found.text);
    const secretAt = kept || this.allowSecrets ? null : secretLine(text);
    if (secretAt) return hold("may hold secrets", { secretAt });
    return Object.assign(file, { text, digest: digest(data) });
  }
}

export const escapeText = (text) =>
  text.replace(/[^\x20-\x7e]/gu, (c) => {
    const code = c.codePointAt(0);
    if (c === "\n") return "\\n";
    if (c === "\r") return "\\r";
    if (c === "\t") return "\\t";
    return code < 0x100 ? "\\x" + code.toString(16).padStart(2, "0")
      : code < 0x10000 ? "\\u" + code.toString(16).padStart(4, "0")
      : "\\U" + code.toString(16).padStart(8, "0");
  });
