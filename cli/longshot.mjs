#!/usr/bin/env node
import { helpText, parseArgs } from "./args.mjs";
import { run } from "./run.mjs";

const parsed = parseArgs(process.argv.slice(2));
if (parsed.ok && parsed.options.help) {
  process.stderr.write(helpText());
} else {
  const report = parsed.ok ? await run(parsed.options) : parsed;
  process.stdout.write(JSON.stringify(report) + "\n");
  // Let stdout drain. Large batch manifests can be bigger than the pipe.
  if (!report.ok) process.exitCode = report.code;
}
