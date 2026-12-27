// The text that goes into the chat.
import { RULES } from "./prompt.js";
import { MAGIC } from "./scan.js";
import { tokens, weigh } from "./text.js";

const LANGUAGES = {
  py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", rb: "ruby",
  rs: "rust", kt: "kotlin", cs: "csharp", sh: "bash", zsh: "bash", yml: "yaml", md: "markdown",
  h: "c", hpp: "cpp", cc: "cpp", ps1: "powershell", tf: "hcl",
};
const PLAIN = new Set(["txt", "log", "example", "sample", "lock"]);
export const TOO_BIG = "left out to fit --max-tokens";

/** One file as a code block. The fence is longer than any in the file. */
export function fenced(file, text) {
  let longest = 2;
  for (const [, ticks] of text.matchAll(/^\s*(`{3,})/gm)) longest = Math.max(longest, ticks.length);
  const fence = "`".repeat(longest + 1);
  const name = file.slice(file.lastIndexOf("/") + 1);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  const language = PLAIN.has(ext) || !/^[a-z0-9+#]+$/.test(ext) ? "" : Object.hasOwn(LANGUAGES, ext) ? LANGUAGES[ext] : ext;
  return `### ${file}\n${fence}${language}\n${text}${text && !text.endsWith("\n") ? "\n" : ""}${fence}\n`;
}

/** The names of all files. Beyond `limit` tokens, files that were not asked for are counted by folder. */
function listing(files, selected, limit) {
  const line = (f) => f.path + (f.text !== undefined ? " *" : f.note ? ` (${f.note})` : "");
  const whole = files.map(line).join("\n");
  if (!limit || tokens(whole) <= limit) return whole;
  const rest = new Map();
  for (const f of files) {
    if (selected.has(f.path)) continue;
    const folder = f.path.slice(0, Math.max(0, f.path.lastIndexOf("/")));
    rest.set(folder, (rest.get(folder) ?? 0) + 1);
  }
  return [
    ...files.filter((f) => selected.has(f.path)).map(line),
    ...[...rest].sort(([a], [b]) => (a < b ? -1 : 1)).map(([folder, n]) => `${folder || "."}/ (${n} more file${n > 1 ? "s" : ""})`),
  ].join("\n");
}

export const head = (name, what) => `${MAGIC} of ${name}\n\n${what}\n`;

/** The intro with the list of files, and the files one by one. Drops the heaviest until all fits. */
export function full(name, files, selected, rules, maxTokens) {
  const intro = () =>
    head(name, "The files of the project. The contents of those marked * follow.") +
    `\n## Files\n\n${listing(files, selected, maxTokens && Math.floor(maxTokens / 3))}\n`;
  const blocks = new Map(files.filter((f) => f.text !== undefined).map((f) => [f, fenced(f.path, f.text)]));
  if (maxTokens) {
    let room = maxTokens - tokens(intro()) - (rules ? tokens(RULES) : 0) - 10;
    const weights = [...blocks].map(([f, block]) => [f, tokens(block)]);
    let total = weights.reduce((sum, [, weight]) => sum + weight, 0);
    for (const [f, weight] of weights.sort((a, b) => b[1] - a[1])) {
      if (total <= room) break;
      total -= weight;
      // A note in the list takes a few tokens as well.
      room -= 10;
      blocks.delete(f);
      delete f.text;
      f.note = TOO_BIG;
    }
  }
  return [intro(), [...blocks.values()]];
}

export const join = (intro, blocks, rules) =>
  [intro, ...(blocks.length ? ["## Contents\n\n" + blocks.join("\n")] : []), ...(rules ? [RULES] : [])].join("\n");

/** A file that is larger than one message, cut between lines. */
function pieces(block, limit) {
  if (tokens(block) <= limit) return [block];
  const [title, fence, ...body] = block.replace(/\n+$/, "").split("\n");
  const close = body.pop();
  const room = Math.max(1, limit - tokens(title + fence + close) - 20);
  const out = [];
  let chunk = [];
  let size = 0;
  let first = 1;
  body.forEach((line, i) => {
    const weight = weigh(line + "\n");
    if (chunk.length && size + weight > room) {
      out.push([first, i, chunk]);
      [chunk, size, first] = [[], 0, i + 1];
    }
    chunk.push(line);
    size += weight;
  });
  out.push([first, body.length, chunk]);
  return out.map(([a, b, lines]) => `${title} (lines ${a}-${b} of ${body.length})\n${fence}\n${lines.join("\n")}\n${close}\n`);
}

function chunks(text, limit) {
  const out = [];
  let chunk = "";
  let size = 0;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const weight = weigh(line);
    if (chunk && size + weight > limit) {
      out.push(chunk);
      [chunk, size] = ["", 0];
    }
    chunk += line;
    size += weight;
  }
  return [...out, chunk];
}

/** The snapshot as several messages of at most `limit` tokens. */
export function split(name, intro, blocks, rules, limit) {
  const whole = join(intro, blocks, rules);
  if (tokens(whole) <= limit) return [whole];
  const room = Math.max(1, limit - 60);
  const parts = [];
  let current = "";
  let size = 0;
  for (const unit of [...chunks(intro, room), ...blocks.flatMap((b) => pieces(b, room)), ...(rules ? [RULES] : [])]) {
    const weight = weigh(unit) + 1;
    if (current && size + weight > room) {
      parts.push(current);
      [current, size] = ["", 0];
    }
    current += (current ? "\n" : "") + unit;
    size += weight;
  }
  parts.push(current);
  return parts.map((part, i) => {
    const what = `Part ${i + 1} of ${parts.length}. ` +
      (i + 1 === parts.length ? "This was the last part." : 'More parts follow. Reply only "OK" until the last one.');
    return head(name, what) + "\n" + (part.startsWith(MAGIC) ? part.split("\n").slice(2).join("\n") : part);
  });
}
