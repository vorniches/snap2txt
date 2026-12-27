#!/usr/bin/env node
import { main } from "../lib/cli.js";

// The reader of a pipe, such as head, may leave early.
process.stdout.on("error", (e) => {
  if (e.code !== "EPIPE") throw e;
});
process.exitCode = main(process.argv.slice(2));
