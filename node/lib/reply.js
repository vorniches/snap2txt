// The blocks in an answer of a model. Everything outside of them is left alone.
import { unix } from "./text.js";

const OPS = ["edit", "create", "rewrite", "delete"];
const OPEN = /^([ \t]*)@@snap(?:[ \t]+(\S+))?(?:[ \t]+(.+?))?[ \t]*$/;
const MARK = /^@@(find|replace|end)[ \t]*$/;
const ESCAPED = /^@@@+(?:snap\b.*|(?:find|replace|end)[ \t]*)$/;
const FENCE = /^[ \t]*(`{3,}|~{3,})[^`]*$/;
// In these files a code block can be part of the text.
const MARKUP = /\.(md|mdx|markdown|rst|txt|mdc|qmd)$/i;

const unquote = (path) => (path.length > 1 && path[0] === path.at(-1) && "`\"'".includes(path[0]) ? path.slice(1, -1) : path);
const filled = (line) => line.trim() !== "";

/** Models sometimes put a code block inside of the markers instead of around them. */
function unfence(lines, path) {
  const first = lines.findIndex(filled);
  const last = lines.findLastIndex(filled);
  if (MARKUP.test(path) || first === last) return lines;
  const opening = FENCE.exec(lines[first]);
  return opening && lines[last].trim() === opening[1] ? lines.slice(first + 1, last) : lines;
}

/** The blocks, and what is wrong with the way they are written. */
export function parse(answer) {
  const blocks = [];
  const problems = [];
  let block = null;
  let indent = "";
  let parts = [];
  let count = 0;
  const cutOff = () => problems.push(`Block ${block.number}, ${block.op} ${block.path}: has no @@end. Was the answer cut off?`);

  function close() {
    const where = `Block ${block.number}, ${block.op} ${block.path}`;
    const names = parts.slice(1).map(([name]) => name);
    if (block.op === "edit") {
      if (!names.length || names.length % 2 || names.some((name, i) => name !== (i % 2 ? "replace" : "find")))
        return problems.push(`${where}: needs pairs of @@find and @@replace.`);
      if (parts[0][1].some(filled)) return problems.push(`${where}: there are lines before @@find.`);
      const texts = parts.slice(1).map(([, lines]) => unfence(lines, block.path));
      for (let i = 0; i < texts.length; i += 2) block.pairs.push([texts[i], texts[i + 1]]);
      if (block.pairs.some(([find]) => !find.some(filled)))
        return problems.push(`${where}: @@find is empty, so there is no telling where the change goes.`);
    } else if (names.length) return problems.push(`${where}: @@find and @@replace belong to edit only.`);
    else if (block.op === "delete") {
      if (parts[0][1].some((line) => filled(line) && !FENCE.test(line)))
        return problems.push(`${where}: a delete block has no lines.`);
    } else block.lines = unfence(parts[0][1], block.path);
    return blocks.push(block);
  }

  for (let line of unix(answer).split("\n")) {
    const opening = OPEN.exec(line);
    if (opening) {
      if (block) cutOff();
      count++;
      indent = opening[1];
      const op = (opening[2] ?? "").toLowerCase();
      const path = unquote(opening[3] ?? "");
      const known = OPS.includes(op) && path;
      if (!known) problems.push(`Block ${count}: \`${line.trim()}\` is not one of @@snap ${OPS.join(" / ")} followed by a path.`);
      block = { op: known ? op : "", path, number: count, lines: [], pairs: [] };
      parts = [["", []]];
      continue;
    }
    // A block inside of a list is indented as a whole.
    if (indent) line = line.startsWith(indent) ? line.slice(indent.length) : line.replace(/^[ \t]+/, "");
    const mark = MARK.exec(line);
    if (!block) {
      if (mark) problems.push(`\`${line.trim()}\` stands outside of a block. One @@end closes the whole block.`);
    } else if (mark?.[1] === "end") {
      if (block.op) close();
      block = null;
      indent = "";
    } else if (mark) parts.push([mark[1], []]);
    else parts.at(-1)[1].push(ESCAPED.test(line) ? line.slice(1) : line);
  }
  if (block) cutOff();
  return { blocks, problems };
}
