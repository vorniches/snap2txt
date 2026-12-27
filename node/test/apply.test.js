import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { files } from "../lib/apply.js";
import { terminal } from "../lib/cli.js";
import { latin, project } from "./project.js";

const CASES = JSON.parse(fs.readFileSync(new URL("../../tests/cases/apply.json", import.meta.url), "utf8"));
const EDIT = "@@snap edit a.py\n@@find\nold\n@@replace\nnew\n@@end\n";
const unix = { skip: process.platform === "win32" };

for (const c of CASES)
  test(c.name, (t) => {
    const p = project(t);
    p.write(c.files);
    const before = p.files();
    p.clipboard = c.answer;
    const code = p.run("apply", "--yes");
    if (c.after) {
      assert.equal(code, 0, p.err);
      assert.deepEqual(p.files(), latin(c.after));
      if (JSON.stringify(p.files()) !== JSON.stringify(before)) {
        assert.equal(p.run("undo"), 0);
        assert.deepEqual(p.files(), before);
      }
    } else {
      assert.equal(code, 1);
      assert.ok(p.clipboard.includes(c.problem), p.clipboard);
      assert.deepEqual(p.files(), before);
    }
  });

test("asks before writing", (t) => {
  const p = project(t);
  p.write({ "a.py": "old\n" });
  p.clipboard = EDIT;
  const ask = t.mock.method(terminal, "ask", () => false);
  assert.equal(p.run("apply"), 1);
  assert.equal(p.files()["a.py"], "old\n");
  ask.mock.mockImplementation(() => true);
  assert.equal(p.run("apply"), 0);
  assert.equal(p.files()["a.py"], "new\n");
});

test("encodings stay", (t) => {
  const p = project(t);
  const cyrillic = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0a]);
  const western = Buffer.from("Caf\xe9 \x80 5 \x96 \xff\n", "latin1");
  const old = Buffer.from("old\n");
  const wide = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
  p.write({ "a.txt": Buffer.concat([cyrillic, old]), "b.txt": Buffer.concat([western, old]), "c.txt": wide("Zo\u00eb\nold\n"),
    "d.txt": "\ufeffZo\u00eb\nold\n" });
  p.clipboard = ["a.txt", "b.txt", "c.txt", "d.txt"].map((f) => EDIT.replace("a.py", f)).join("");
  assert.equal(p.run("apply", "-y"), 0, p.err);
  const read = (f) => fs.readFileSync(path.join(p.root, f));
  assert.deepEqual(read("a.txt"), Buffer.concat([cyrillic, Buffer.from("new\n")]));
  assert.deepEqual(read("b.txt"), Buffer.concat([western, Buffer.from("new\n")]));
  assert.deepEqual(read("c.txt"), wide("Zo\u00eb\nnew\n"));
  assert.deepEqual(read("d.txt"), Buffer.from("\ufeffZo\u00eb\nnew\n"));
  p.run("b.txt", "--stdout");
  assert.ok(p.out.includes("Caf\u00e9 \u20ac 5 \u2013 \u00ff"), p.out);
  p.clipboard = EDIT.replace("a.py", "a.txt").replace("old", "new").replace("\nnew\n@@end", "\n\u4e2d\n@@end");
  assert.equal(p.run("apply", "-y"), 1);
  assert.match(p.clipboard, /stored as cp1251/);
});

test("a failure halfway takes everything back", (t) => {
  const p = project(t);
  p.write({ "a.py": "old\n", "b.py": "old\n" });
  const before = p.files();
  p.clipboard = EDIT + "@@snap create new/c.py\nx\n@@end\n" + EDIT.replace("a.py", "b.py");
  const rename = files.rename;
  let calls = 0;
  t.mock.method(files, "rename", (from, to) => {
    if (++calls === 3) throw new Error("disk full");
    rename(from, to);
  });
  assert.equal(p.run("apply", "-y"), 1);
  assert.match(p.err, /disk full/);
  assert.deepEqual(p.files(), before);
  assert.ok(!fs.existsSync(path.join(p.root, "new")));
  assert.equal(p.run("undo"), 1);
});

test("undo keeps later work", (t) => {
  const p = project(t);
  p.write({ "a.py": "old\n" });
  p.clipboard = EDIT;
  p.run("apply", "-y");
  p.write({ "a.py": "mine\n" });
  assert.equal(p.run("undo"), 1);
  assert.equal(p.files()["a.py"], "mine\n");
});

test("undo goes back step by step", (t) => {
  const p = project(t);
  p.write({ "a.py": "1\n" });
  for (const [old, now] of ["12", "23"]) {
    p.clipboard = `@@snap edit a.py\n@@find\n${old}\n@@replace\n${now}\n@@end`;
    p.run("apply", "-y");
  }
  p.run("undo");
  assert.equal(p.files()["a.py"], "2\n");
  p.run("undo");
  assert.equal(p.files()["a.py"], "1\n");
});

test("links are not followed", unix, (t) => {
  const p = project(t);
  const outside = path.join(p.top, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "a.py"), "old\n");
  fs.symlinkSync(outside, path.join(p.root, "link"));
  fs.symlinkSync(path.join(outside, "a.py"), path.join(p.root, "a.py"));
  for (const answer of [EDIT, EDIT.replace("a.py", "link/a.py"), "@@snap create link/b.py\nx\n@@end"]) {
    p.clipboard = answer;
    assert.equal(p.run("apply", "-y"), 1);
  }
  assert.deepEqual(fs.readdirSync(outside), ["a.py"]);
  assert.equal(fs.readFileSync(path.join(outside, "a.py"), "utf8"), "old\n");
});

test("mode stays", unix, (t) => {
  const p = project(t);
  p.write({ "a.py": "old\n" });
  fs.chmodSync(path.join(p.root, "a.py"), 0o755);
  p.clipboard = EDIT;
  p.run("apply", "-y");
  assert.equal(fs.statSync(path.join(p.root, "a.py")).mode & 0o777, 0o755);
});

test("the diff shows control characters", (t) => {
  const p = project(t);
  p.write({ "a.py": "old\n" });
  p.clipboard = EDIT.replace("new", "evil()\x1b[2K\rharmless \u202e");
  p.run("apply", "-n");
  assert.ok(!/[\x1b\u202e]/.test(p.out) && p.out.includes("evil()\\x1b[2K"), p.out);
});

test("feedback never shows a hidden file", (t) => {
  const p = project(t);
  p.write({ "a.py": "current = 1\n", "b.log": "hidden line\n", ".gitignore": "*.log\n" });
  p.clipboard = EDIT + EDIT.replace("a.py", "b.log");
  assert.equal(p.run("apply", "-y"), 1);
  assert.ok(p.clipboard.includes("current = 1") && !p.clipboard.includes("hidden line"));
});
