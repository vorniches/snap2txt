// The clipboard, through the programs every system has for it.
import { spawnSync } from "node:child_process";

import { Trouble } from "./scan.js";

const COPY =
  "[Console]::InputEncoding = New-Object Text.UTF8Encoding $false; Set-Clipboard -Value ([Console]::In.ReadToEnd())";
const PASTE =
  "[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false; [Console]::Out.Write((Get-Clipboard -Raw))";

/** Pairs of commands to copy and to paste, the most fitting first. */
function commands() {
  if (process.platform === "darwin") return [[["pbcopy"], ["pbpaste"]]];
  const shell = ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command"];
  const windows = [[[...shell, COPY], [...shell, PASTE]]];
  if (process.platform === "win32") return windows;
  const found = [];
  if (process.env.WAYLAND_DISPLAY) found.push([["wl-copy"], ["wl-paste", "--no-newline"]]);
  if (process.env.DISPLAY)
    found.push(
      [["xclip", "-selection", "clipboard"], ["xclip", "-selection", "clipboard", "-o"]],
      [["xsel", "--clipboard", "--input"], ["xsel", "--clipboard", "--output"]],
    );
  if (process.env.TERMUX_VERSION) found.push([["termux-clipboard-set"], ["termux-clipboard-get"]]);
  // Linux inside Windows.
  return process.env.WSL_DISTRO_NAME ? [...found, ...windows] : found;
}

function run(which, input) {
  // pbcopy and pbpaste take the encoding from the locale, which may be missing.
  const env = process.platform === "darwin" ? { ...process.env, LC_ALL: "en_US.UTF-8" } : process.env;
  for (const pair of commands()) {
    const [program, ...args] = pair[which];
    // Programs that copy may stay in the background, so their output is not waited for.
    const done = spawnSync(program, args, {
      input, env, timeout: 30_000, maxBuffer: 2 ** 28, windowsHide: true,
      stdio: ["pipe", which === 0 ? "ignore" : "pipe", "ignore"],
    });
    if (!done.error && done.status === 0) return done.stdout?.toString("utf8") ?? "";
  }
  throw new Trouble(
    "There is no clipboard here. " +
      (which === 0
        ? "Write to a file with -o, or to the terminal with --stdout."
        : "Save the message to a file and name it, or pipe it in and use `-` as the name."),
  );
}

export const clipboard = {
  copy: (text) => void run(0, text),
  paste: () => run(1),
};
