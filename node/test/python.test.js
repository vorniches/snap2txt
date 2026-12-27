// Both versions have to give the same text, down to the byte.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = fileURLToPath(new URL("../..", import.meta.url));
const PYTHON = process.platform === "win32" ? "python" : "python3";
const skip = spawnSync(PYTHON, ["--version"]).status !== 0 && "there is no Python here";

for (const args of [[], ["--max-tokens", "20k"], ["--split", "9k"], ["-i", "*.py", "-e", "tests/", "--no-rules"]])
  test(`same as the Python version: ${args.join(" ") || "no flags"}`, { skip }, (t) => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), "snap2txt-"));
    t.after(() => fs.rmSync(state, { recursive: true, force: true }));
    const run = (command, first) => {
      const env = { ...process.env, SNAP2TXT_STATE: state, PYTHONDONTWRITEBYTECODE: "1" };
      const done = spawnSync(command, [...first, ...args, "--stdout"], { cwd: REPO, env, encoding: "utf8", maxBuffer: 2 ** 28 });
      assert.equal(done.status, 0, done.stderr);
      return [done.stdout, done.stderr].map((text) => text.replaceAll("\r\n", "\n"));
    };
    assert.deepEqual(run(process.execPath, ["node/bin/snap2txt.js"]), run(PYTHON, ["-m", "snap2txt"]));
  });
