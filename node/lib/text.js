// Files as text: their encoding, line endings, and what looks like a secret in them.

const BOMS = [
  [Buffer.from([0xef, 0xbb, 0xbf]), "utf-8"],
  [Buffer.from([0xff, 0xfe]), "utf-16le"],
  [Buffer.from([0xfe, 0xff]), "utf-16be"],
];

const label = (codec) => {
  const name = codec.toLowerCase().replaceAll("_", "-");
  if (/^(latin-?1|iso-?8859-1)$/.test(name)) return "latin-1";
  return name.replace(/^cp(125\d|874)$/, "windows-$1").replace(/^cp866$/, "ibm866").replace(/^cp936$/, "gbk");
};

// What windows-1252 has in place of the control characters of latin-1. Bytes without a meaning are \ufffd.
const WESTERN =
  "\u20ac\ufffd\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\ufffd\u017d\ufffd" +
  "\ufffd\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\ufffd\u017e\u0178";

/** Node takes windows-1252 for latin-1 in some versions, so these two are decoded here. */
const western = (name) => ({
  decode(bytes) {
    const text = Buffer.from(bytes).toString("latin1");
    if (name === "latin-1") return text;
    const out = text.replace(/[\x80-\x9f]/g, (c) => WESTERN[c.charCodeAt(0) - 0x80]);
    if (out.includes("\ufffd")) throw new TypeError("not windows-1252");
    return out;
  },
});

function decoder(codec) {
  const name = label(codec);
  return name === "latin-1" || name === "windows-1252" ? western(name) : new TextDecoder(name, { fatal: true, ignoreBOM: true });
}

export function knownEncoding(codec) {
  try {
    return Boolean(decoder(codec));
  } catch {
    return false;
  }
}

/** Characters of an encoding by their bytes. Only decoders come with JavaScript, so this turns one around. */
const tables = new Map();
function table(codec) {
  const name = label(codec);
  if (tables.has(name)) return tables.get(name);
  const map = new Map();
  const add = (...bytes) => {
    try {
      const text = decoder(codec).decode(Uint8Array.from(bytes));
      if ([...text].length === 1 && !map.has(text)) map.set(text, bytes);
      return true;
    } catch {
      return false;
    }
  };
  for (let a = 0; a < 256; a++) if (!add(a)) for (let b = 0x30; b < 256; b++) add(a, b);
  tables.set(name, map);
  return map;
}

export class EncodeError extends Error {
  constructor(char) {
    super(`no ${char}`);
    this.char = char;
  }
}

function encode(text, codec) {
  const name = label(codec);
  if (name === "utf-8") return Buffer.from(text, "utf8");
  if (name === "utf-16le") return Buffer.from(text, "utf16le");
  if (name === "utf-16be") return Buffer.from(text, "utf16le").swap16();
  const map = table(codec);
  const bytes = [];
  for (const char of text) {
    const found = map.get(char);
    if (!found) throw new EncodeError(char);
    for (const byte of found) bytes.push(byte);
  }
  return Buffer.from(bytes);
}

/** A decoded file that can be turned into the same bytes again. */
export class Text {
  constructor(text, codec = "utf-8", bom = Buffer.alloc(0)) {
    this.text = text;
    this.codec = codec;
    this.bom = bom;
  }

  encode() {
    return Buffer.concat([this.bom, encode(this.text, this.codec)]);
  }
}

/** Cyrillic words are runs of high bytes, in Western text such bytes stand alone. */
function legacyCodec(data) {
  let high = 0;
  let inRuns = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] < 0x80) continue;
    high++;
    if (data[i - 1] >= 0x80 || data[i + 1] >= 0x80) inRuns++;
  }
  return inRuns > 0.6 * high ? "cp1251" : "cp1252";
}

/** The text of a file, or null when it is binary. `fallback` is the encoding of files that are not Unicode. */
export function decode(data, fallback) {
  for (const [bom, codec] of BOMS) {
    if (data.subarray(0, bom.length).equals(bom)) {
      try {
        return new Text(decoder(codec).decode(data.subarray(bom.length)), codec, bom);
      } catch {
        return null;
      }
    }
  }
  if (data.includes(0)) return null;
  try {
    return new Text(decoder("utf-8").decode(data));
  } catch {
    // Not Unicode.
  }
  if (data.some((b) => b < 9 || (b > 13 && b < 27) || (b > 27 && b < 32))) return null;
  for (const codec of [fallback || legacyCodec(data), "latin-1"]) {
    // The one byte without a meaning in cp1251, which decoders let through.
    if (codec === "cp1251" && data.includes(0x98)) continue;
    try {
      const found = new Text(decoder(codec).decode(data), codec);
      if (found.encode().equals(data)) return found;
    } catch {
      // The next one.
    }
  }
  return null;
}

export const unix = (text) => text.replace(/\r\n?/g, "\n");

/** Lines with their endings, only at line breaks an editor would show. */
export const linesOf = (text) => text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? [];
export const bareLine = (line) => line.replace(/[\r\n]+$/, "");

/** The line ending most lines of the text have. */
export function newlineOf(text) {
  const counts = { "\n": 0, "\r\n": 0, "\r": 0 };
  for (const [end] of text.matchAll(/\r\n|\r|\n/g)) counts[end]++;
  return Object.keys(counts).reduce((best, end) => (counts[end] > counts[best] ? end : best));
}

const SECRET = new RegExp(
  [
    "-----BEGIN [A-Z ]*PRIVATE KEY-----",
    "\\b(?:AKIA|ASIA)[0-9A-Z]{16}\\b",
    "\\bgh[pousr]_[A-Za-z0-9]{36}",
    "\\bgithub_pat_[A-Za-z0-9_]{40}",
    "\\bglpat-[A-Za-z0-9_-]{20}",
    "\\bsk-(?:ant|proj|svcacct|or)-[A-Za-z0-9_-]{20}",
    "\\bsk-[A-Za-z0-9]{40}",
    "\\b[sr]k_live_[A-Za-z0-9]{20}",
    "\\bxox[abeprs]-[A-Za-z0-9-]{20}",
    "\\bAIza[A-Za-z0-9_-]{35}",
    "\\bnpm_[A-Za-z0-9]{36}",
    "\\bpypi-[A-Za-z0-9_-]{50}",
    "\\b[0-9]{8,10}:AA[A-Za-z0-9_-]{33}\\b",
    "_authToken\\s*=\\s*[A-Za-z0-9]",
  ].join("|"),
);

/** The number of the first line that holds something like a key. */
export function secretLine(text) {
  const at = text.search(SECRET);
  return at < 0 ? null : text.slice(0, at).split("\n").length;
}

/** About how many tokens the text takes, within a fifth or so. Models count differently. */
export const tokens = (text) => Math.ceil(weigh(text));

/** The same without rounding, for sums over many small pieces. */
export function weigh(text) {
  let ascii = 0;
  let wide = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) ascii++;
    else if (c < 0x2e80) other++;
    // The second half of a character outside of the basic plane.
    else if (c < 0xdc00 || c > 0xdfff) wide++;
  }
  return ascii / 3.5 + other / 2.2 + wide * 1.1;
}
