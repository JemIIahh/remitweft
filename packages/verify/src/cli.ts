import { runCli } from "./cli-main.js";

const write = (stream: NodeJS.WriteStream) => (text: string) => new Promise<void>((resolve) => void stream.write(text, () => resolve()));

// process.exit (not just exitCode): open keep-alive RPC sockets would otherwise hold the process for seconds
runCli(process.argv.slice(2), {
  stdout: write(process.stdout),
  stderr: write(process.stderr),
  env: process.env,
  stdoutIsTTY: Boolean(process.stdout.isTTY),
}).then((code) => process.exit(code));
