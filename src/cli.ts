#!/usr/bin/env node
import { writeSync } from 'node:fs';
import { parseArgs, loadConfig, HELP } from './config.js';
import { ConfigurationError } from './configuration/model.js';
import { runInspection } from './inspect.js';
import {
  collectRedactionPolicy,
  redactString,
  type RedactionPolicy,
} from './redact.js';
import { runValidation } from './run/run-validation.js';
import { TOOL_VERSION } from './tool.js';
import type { ResolvedValidatorConfig } from './types.js';

let fatalConfig: ResolvedValidatorConfig | undefined;
let fatalReported = false;

function fatalReasonText(reason: unknown): string {
  if (reason instanceof ConfigurationError) return reason.message;
  if (reason instanceof Error) return reason.stack || reason.message;
  return String(reason);
}

/** Writes one redacted fatal diagnostic. Process-level callers terminate immediately afterward. */
function reportFatal(reason: unknown): void {
  if (fatalReported) return;
  fatalReported = true;
  let text = 'Unexpected fatal error';
  try {
    const secrets: RedactionPolicy = fatalConfig
      ? collectRedactionPolicy(fatalConfig)
      : [];
    text = redactString(fatalReasonText(reason), secrets);
  } catch {
    // The last-resort reporter must never recurse into another fatal error.
  }
  try {
    writeSync(2, `${text}\n`);
  } catch {
    // There is no safe output fallback when stderr itself cannot be written.
  }
  process.exitCode = 1;
}

function terminateOnFatalEvent(reason: unknown): never {
  reportFatal(reason);
  process.exit(1);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.version) {
    process.stdout.write(`${TOOL_VERSION}\n`);
    return;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return;
  }
  if (args.command === 'inspect') {
    const config = await loadConfig(args.configPath, { ...args, dryRun: true });
    fatalConfig = config;
    const { text } = await runInspection(config, {
      reportPath: args.reportPath,
      fixturesDir: args.fixturesDir,
    });
    process.stdout.write(text);
    return;
  }

  const config = await loadConfig(args.configPath, args);
  fatalConfig = config;
  for (const credential of config.unresolvedCredentials ?? []) {
    console.warn(
      `[warn] ${credential}; no API request will be sent. Set the variable, or set it to an empty value to send no credential deliberately.`,
    );
  }
  await runValidation(config, { log: (message) => console.log(message) });
}

process.on('unhandledRejection', terminateOnFatalEvent);
process.on('uncaughtException', terminateOnFatalEvent);
main().catch(reportFatal);
