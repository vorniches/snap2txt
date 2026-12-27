import assert from "node:assert/strict";
import { test } from "node:test";

import { tokens } from "../lib/text.js";
import { project } from "./project.js";

const holds = (text, words) => words.filter((word) => text.includes(word));

test("clean without any flags", (t) => {
  const p = project(t);
  p.write({ "src/a.js": "A1", ".git/config": "G1", "node_modules/m/i.js": "N1", ".env": "S1", "out/x.txt": "O1", ".gitignore": "out/\n",
    "logo.png": Buffer.from([0x89, 0, 0]), "yarn.lock": "L1" });
  p.run();
  assert.equal(p.run(), 0);
  assert.deepEqual(holds(p.output(), ["A1", "G1", "N1", "S1", "O1", "L1"]), ["A1"]);
  assert.match(p.output(), /\.env \(may hold secrets\)\n\.gitignore \*\nlogo\.png \(binary\)\nyarn\.lock \(generated\)\nsrc\/a\.js \*/);
  assert.match(p.err, /Held back, may hold secrets: \.env/);
});

test("changed, get and what the model wrote", (t) => {
  const p = project(t);
  p.write({ "a.py": "a1\n", "b.py": "b1\n", "c.py": "c1\n" });
  assert.equal(p.run("--changed", "-c"), 1);
  p.run("-c");
  p.clipboard = "@@snap edit a.py\n@@find\na1\n@@replace\na2\n@@end\n@@snap delete c.py\n@@end";
  assert.equal(p.run("apply", "-y"), 0, p.err);
  p.write({ "b.py": "b2\n" });
  p.run("--changed", "-c");
  assert.deepEqual(holds(p.clipboard, ["a2", "b2", "Deleted"]), ["b2"]);
  p.clipboard = "Please show `a.py`.";
  assert.equal(p.run("get"), 0);
  assert.deepEqual(holds(p.clipboard, ["a2", "b2"]), ["a2"]);
});

test("limits", (t) => {
  const p = project(t);
  p.write({ "big.py": Array.from({ length: 3000 }, (_, i) => `value_${i} = ${i}`).join("\n") + "\n", "small.py": "small = 1\n" });
  p.run("--max-tokens", "1500");
  assert.ok(tokens(p.output()) <= 1500 && p.output().includes("small = 1") && !p.output().includes("value_7 "));
  p.run("--split", "4k");
  const parts = Object.entries(p.files()).filter(([name]) => name.startsWith("project_contents."));
  assert.ok(parts.length > 3 && parts.every(([, text]) => tokens(text) <= 4000));
  assert.equal(parts.map(([, text]) => text.match(/^value_\d+ = \d+$/gm)?.length ?? 0).reduce((a, b) => a + b), 3000);
});

test("wrong command lines", (t) => {
  const p = project(t);
  p.write({ "main.py": "x\n" });
  assert.equal(p.run("--wl"), 2);
  assert.match(p.err, /--include/);
  assert.equal(p.run("--copy", "--stdout"), 2);
  assert.equal(p.run("--nonsense"), 2);
  assert.equal(p.run("-o", "main.py"), 1);
  assert.equal(p.run(".."), 1);
  assert.equal(p.files()["main.py"], "x\n");
});
