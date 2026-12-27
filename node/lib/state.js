// What the chat has seen of a project, and what is needed to undo an answer. Kept outside of the project.
// The Python version uses the same files, so the two can take turns.
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function stateFolder(root) {
  const { SNAP2TXT_STATE, LOCALAPPDATA, XDG_STATE_HOME } = process.env;
  const home =
    SNAP2TXT_STATE ||
    (process.platform === "win32"
      ? path.join(LOCALAPPDATA || os.homedir(), "snap2txt")
      : path.join(XDG_STATE_HOME || path.join(os.homedir(), ".local/state"), "snap2txt"));
  const folder = path.join(home, createHash("sha256").update(root).digest("hex").slice(0, 16));
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  return folder;
}

export function writeJson(file, data) {
  const part = path.join(path.dirname(file), `.${randomBytes(6).toString("hex")}`);
  fs.writeFileSync(part, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  fs.renameSync(part, file);
}

/** The files the chat knows: by the digest of the contents it was given, or null for those only named to it. */
export class Seen {
  constructor(root) {
    this.path = path.join(stateFolder(root), "seen.json");
    try {
      this.files = new Map(Object.entries(JSON.parse(fs.readFileSync(this.path, "utf8"))));
    } catch {
      this.files = null;
    }
  }

  save() {
    writeJson(this.path, Object.fromEntries(this.files ?? []));
  }
}
