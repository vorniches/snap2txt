// Patterns in .gitignore syntax, and the lists snap2txt brings along.

// Version control data. Nothing brings it back.
export const VCS = new Set([".git", ".hg", ".svn", ".jj"]);

// Dependencies, caches and leftovers of tools. Skipped even without a .gitignore.
export const NOISE = [
  "node_modules/",
  "bower_components/",
  "__pycache__/",
  "*.py[co]",
  ".venv/",
  "venv/",
  ".tox/",
  ".nox/",
  ".mypy_cache/",
  ".pytest_cache/",
  ".ruff_cache/",
  "*.egg-info/",
  ".next/",
  ".nuxt/",
  ".svelte-kit/",
  ".gradle/",
  ".terraform/",
  ".idea/",
  ".DS_Store",
  "Thumbs.db",
];

// Named in the list of files, but their contents stay here.
export const SECRETS = [
  ".env",
  ".env.*",
  "*.env",
  "*.env.*",
  ".envrc",
  "!*.example",
  "!*.sample",
  "!*.template",
  "!example.env",
  "!sample.env",
  "*.pem",
  "*.key",
  "*.p12",
  "*.pfx",
  "*.jks",
  "*.keystore",
  "*.kdbx",
  "id_rsa",
  "id_dsa",
  "id_ecdsa",
  "id_ed25519",
  ".netrc",
  ".pypirc",
  ".htpasswd",
  ".git-credentials",
];

// Written by tools and of little use in a chat. Named, without contents.
export const GENERATED = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lock",
  "bun.lockb",
  "uv.lock",
  "poetry.lock",
  "Pipfile.lock",
  "Cargo.lock",
  "composer.lock",
  "Gemfile.lock",
  "go.sum",
  "flake.lock",
  "*.min.js",
  "*.min.css",
  "*.map",
];

export const escapeRegExp = (s) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const escapeInClass = (c) => (/[\\\]^[-]/.test(c) ? "\\" + c : c);

/** The regular expression of one pattern without its leading and trailing slash. */
function translate(pattern) {
  const p = [...pattern];
  let out = "";
  let i = 0;
  while (i < p.length) {
    let c = p[i++];
    if (c === "*") {
      const start = i - 1;
      while (p[i] === "*") i++;
      const whole = (start === 0 || p[start - 1] === "/") && (i === p.length || p[i] === "/");
      if (i - start > 1 && whole) {
        out += i === p.length ? ".+" : "(?:.*/)?";
        i++;
      } else out += "[^/]*";
    } else if (c === "?") out += "[^/]";
    else if (c === "\\") {
      if (i === p.length) throw new SyntaxError("trailing backslash");
      out += escapeRegExp(p[i++]);
    } else if (c === "[") {
      const negated = p[i] === "!" || p[i] === "^";
      if (negated) i++;
      let chars = "";
      for (let first = true; ; first = false) {
        if (i >= p.length) throw new SyntaxError("unclosed character class");
        c = p[i++];
        if (c === "]" && !first) break;
        if (c === "\\" && i < p.length) chars += escapeInClass(p[i++]);
        else chars += c === "-" ? c : escapeInClass(c);
      }
      out += `(?!/)[${negated ? "^" : ""}${chars}]`;
    } else out += escapeRegExp(c);
  }
  return out;
}

/** Patterns of one file. Paths are relative to the folder that file lies in. */
export class Rules {
  constructor(lines, ignoreCase = false) {
    this.rules = [];
    for (let line of lines) {
      line = line.replace(/[\r\n]+$/, "");
      while (line.endsWith(" ") && !line.endsWith("\\ ")) line = line.slice(0, -1);
      if (!line || line.startsWith("#")) continue;
      const ignored = !line.startsWith("!");
      if (!ignored) line = line.slice(1);
      const onlyDir = line.endsWith("/");
      if (onlyDir) line = line.slice(0, -1);
      const anchored = line.includes("/");
      if (line.startsWith("/")) line = line.slice(1);
      if (!line) continue;
      try {
        const regex = new RegExp(`^${anchored ? "" : "(?:.*/)?"}${translate(line)}$`, ignoreCase ? "sui" : "su");
        this.rules.unshift({ ignored, onlyDir, regex });
      } catch {
        // Git takes a broken pattern for one that matches nothing.
      }
    }
  }

  /** true: ignored. false: brought back with `!`. null: not mentioned. */
  match(path, isDir = false) {
    const rule = this.rules.find((r) => (isDir || !r.onlyDir) && r.regex.test(path));
    return rule ? rule.ignored : null;
  }

  /** Whether the file or a folder above it matches. */
  covers(path) {
    const parts = path.split("/");
    let found = null;
    for (let i = 1; i <= parts.length; i++) found = this.match(parts.slice(0, i).join("/"), i < parts.length) ?? found;
    return Boolean(found);
  }
}

export const NOISE_RULES = new Rules(NOISE);
export const SECRET_RULES = new Rules(SECRETS, true);
export const GENERATED_RULES = new Rules(GENERATED);
