// An empty project with a clipboard and a memory of its own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { main } from "../lib/cli.js";
import { clipboard } from "../lib/clipboard.js";

export function project(t) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "snap2txt-")));
  const root = path.join(top, "app");
  const before = process.cwd();
  fs.mkdirSync(root);
  process.chdir(root);
  process.env.SNAP2TXT_STATE = path.join(top, "state");
  const p = { top, root, clipboard: "", out: "", err: "" };
  t.mock.method(clipboard, "copy", (text) => void (p.clipboard = text));
  t.mock.method(clipboard, "paste", () => p.clipboard);
  t.after(() => {
    process.chdir(before);
    fs.rmSync(top, { recursive: true, force: true });
  });
  p.write = (files) => {
    for (const [file, data] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), data);
    }
  };
  p.files = () =>
    Object.fromEntries(
      fs.readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.join(e.parentPath, e.name))
        .sort()
        .map((file) => [path.relative(root, file).replaceAll("\\", "/"), fs.readFileSync(file).toString("latin1")]),
    );
  p.run = (...argv) => {
    p.out = p.err = "";
    const { stdout, stderr } = process;
    const [write, writeError] = [stdout.write, stderr.write];
    stdout.write = (text) => ((p.out += text), true);
    stderr.write = (text) => ((p.err += text), true);
    try {
      return main(argv);
    } finally {
      stdout.write = write;
      stderr.write = writeError;
    }
  };
  p.output = () => fs.readFileSync(path.join(root, "project_contents.txt"), "utf8");
  return p;
}

export const latin = (files) =>
  Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, Buffer.from(v).toString("latin1")]));
