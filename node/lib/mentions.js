// Which files of the project a message asks for.
import { escapeRegExp } from "./ignore.js";

const WORD = "\\p{L}\\p{N}_";
const BEFORE = `(?<![${WORD}./~\\-])(?:\\./)?`;
const AFTER = `(?![${WORD}/\\-])(?!\\.[${WORD}])`;

/** Paths the message names, and names that fit several files. */
export function find(message, paths) {
  const text = message.replaceAll("\\", "/");
  const fits = new Map();
  for (const file of paths) {
    const parts = file.split("/");
    for (let i = 0; i < parts.length; i++) {
      const name = parts.slice(i).join("/");
      if (text.includes(name)) fits.set(name, [...(fits.get(name) ?? []), file]);
    }
  }
  const found = new Set();
  const unclear = [];
  for (const [name, candidates] of fits) {
    // A file called `test` or `run` is a common word unless it is set as code.
    const common = !/[./]/.test(name) && name === name.toLowerCase() && name !== name.toUpperCase();
    const pattern = common ? "`" + escapeRegExp(name) + "`" : BEFORE + escapeRegExp(name) + AFTER;
    if (!new RegExp(pattern, "u").test(text)) continue;
    if (candidates.includes(name)) found.add(name);
    else if (candidates.length === 1) found.add(candidates[0]);
    else unclear.push([name, candidates]);
  }
  return [paths.filter((p) => found.has(p)), unclear.filter(([, c]) => !c.some((p) => found.has(p)))];
}
