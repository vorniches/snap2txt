// A unified diff of two lists of lines, after Myers.

/** Pairs of equal lines, or null if the two have too little in common to look further. */
function matches(a, b) {
  const max = Math.min(a.length + b.length, 3000);
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice(max - d, max + d + 3));
    for (let k = -d; k <= d; k += 2) {
      const at = max + 1 + k;
      let x = k === -d || (k !== d && v[at - 1] < v[at + 1]) ? v[at + 1] : v[at - 1] + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++;
      v[at] = x;
      if (x >= a.length && x - k >= b.length) return walkBack(a, b, trace);
    }
  }
  return null;
}

function walkBack(a, b, trace) {
  const out = [];
  let [x, y] = [a.length, b.length];
  for (let d = trace.length - 1; d >= 0 && (x || y); d--) {
    // The slice of step d starts at diagonal -d - 1.
    const at = (k) => trace[d][k + d + 1];
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const from = d === 0 ? 0 : down ? at(k + 1) : at(k - 1);
    const fromY = d === 0 ? 0 : from - (down ? k + 1 : k - 1);
    const start = d === 0 ? 0 : down ? from : from + 1;
    while (x > start) out.push([--x, --y]);
    [x, y] = [from, fromY];
  }
  return out.reverse();
}

/** The lines of a unified diff, without the two that name the files. */
export function unified(a, b, context = 3) {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  const pairs = matches(a.slice(head, a.length - tail), b.slice(head, b.length - tail)) ?? [];

  // Every line with its sign and its place in both files.
  const lines = [];
  let [x, y] = [0, 0];
  const upTo = (i, j) => {
    while (x < i) lines.push(["-", a[x++], x, y]);
    while (y < j) lines.push(["+", b[y++], x, y]);
  };
  const same = () => lines.push([" ", a[x++], x, ++y]);
  while (x < head) same();
  for (const [i, j] of pairs) {
    upTo(head + i, head + j);
    same();
  }
  upTo(a.length - tail, b.length - tail);
  while (x < a.length) same();

  const out = [];
  let i = 0;
  while ((i = lines.findIndex((line, n) => n >= i && line[0] !== " ")) >= 0) {
    const start = Math.max(0, i - context);
    let end = i;
    for (let n = i; n < lines.length && n <= end + 2 * context; n++) if (lines[n][0] !== " ") end = n;
    const hunk = lines.slice(start, end + 1 + context);
    const range = (skip, column) => {
      const n = hunk.filter(([sign]) => sign !== skip).length;
      const first = hunk[0][column] + (hunk[0][0] === skip ? 1 : 0);
      return n === 1 ? `${first}` : `${n ? first : first - 1},${n}`;
    };
    out.push(`@@ -${range("+", 2)} +${range("-", 3)} @@`, ...hunk.map(([sign, line]) => sign + line));
    i = start + hunk.length;
  }
  return out;
}
