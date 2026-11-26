#!/usr/bin/env node
import { cleanOutput } from "./shell.js";
import { run } from "./cli.js";
import { realDeps } from "./context.js";

// `remitweft status | head` closes the pipe early; that is not an error worth a stack trace.
process.stdout.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EPIPE") process.exit(0);
  throw e;
});

run(process.argv.slice(2), realDeps()).then(
  (code) => {
    process.exitCode = code;
  },
  (e) => {
    process.stderr.write(cleanOutput(`error: ${e instanceof Error ? e.message : String(e)}\n`));
    process.exitCode = 70;
  },
);
