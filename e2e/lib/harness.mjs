// Case runner: builds a world, writes the case's config and .env, runs the CLI as a
// user would, then applies the shared checks (C1–C5) and the case's own oracle.
// Every check failure is collected (soft assertions) so one early failure cannot
// hide the others; the full verdict is written to .runs/<case>/result.json.
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startWorld } from './world.mjs';
import { makeCanary, makeSpecialCanary } from './canary.mjs';
import { sharedChecks } from './checks.mjs';

export const E2E_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
export const REPO_ROOT = path.resolve(E2E_ROOT, '..');
export const RUNS_ROOT = path.join(E2E_ROOT, '.runs');
const DEFAULT_CLI = path.join(REPO_ROOT, 'dist', 'src', 'cli.js');

export class Verdict {
  constructor(caseId) {
    this.caseId = caseId;
    this.failures = [];
    this.passes = [];
    this.observations = [];
  }
  /** Record a check. `spec` names the normative source of the expectation. */
  check(label, ok, detail = {}) {
    (ok ? this.passes : this.failures).push({ label, ...detail });
    return ok;
  }
  equal(label, actual, expected, spec) {
    return this.check(label, deepEqual(actual, expected), { expected, actual, spec });
  }
  atLeast(label, actual, minimum, spec) {
    return this.check(label, typeof actual === 'number' && actual >= minimum, { expected: `>= ${minimum}`, actual, spec });
  }
  atMost(label, actual, maximum, spec) {
    return this.check(label, typeof actual === 'number' && actual <= maximum, { expected: `<= ${maximum}`, actual, spec });
  }
  includes(label, collection, item, spec) {
    const list = [...(collection ?? [])];
    return this.check(label, list.some((value) => deepEqual(value, item)), { expected: `includes ${JSON.stringify(item)}`, actual: list, spec });
  }
  excludes(label, collection, item, spec) {
    const list = [...(collection ?? [])];
    return this.check(label, !list.some((value) => deepEqual(value, item)), { expected: `excludes ${JSON.stringify(item)}`, actual: list, spec });
  }
  match(label, value, pattern, spec) {
    return this.check(label, pattern.test(String(value ?? '')), { expected: String(pattern), actual: truncate(value), spec });
  }
  /** Something the docs do not define; reported for triage as a question, never a failure. */
  observe(label, value) {
    this.observations.push({ label, value });
  }
}

function truncate(value, max = 2000) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > max ? `${text.slice(0, max)}…` : value;
}

export function deepEqual(a, b) {
  return JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
  return value;
}

export async function runCli({ args, cwd, env = {}, timeoutMs = 180_000, cli = process.env.E2E_CLI || DEFAULT_CLI, nodeArgs = [], command }) {
  const started = performance.now();
  // Only the variables a user's shell would plausibly carry, plus the case's own.
  const baseEnv = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']
    .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return await new Promise((resolve) => {
    // `command` runs an installed binary (S18) instead of node + the repository CLI.
    const child = command
      ? spawn(command, args, { cwd, env: { ...baseEnv, ...env }, windowsHide: true, shell: process.platform === 'win32' })
      : spawn(process.execPath, [...nodeArgs, cli, ...args], { cwd, env: { ...baseEnv, ...env }, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut, durationMs: Math.round(performance.now() - started) });
    });
  });
}

export async function readJsonIfExists(file) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return undefined; }
}

export async function listFiles(directory) {
  if (!existsSync(directory)) return [];
  const entries = await fs.readdir(directory, { withFileTypes: true, recursive: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
}

/**
 * Run one case definition:
 *   { id, spec, setup(world, ctx) → { config?, args?, env?, files?, command? }, verify(result, verdict, ctx), checks? }
 */
export async function runCase(definition) {
  const caseDir = path.join(RUNS_ROOT, definition.id);
  await fs.rm(caseDir, { recursive: true, force: true });
  await fs.mkdir(caseDir, { recursive: true });
  const world = await startWorld();
  const verdict = new Verdict(definition.id);
  const ctx = {
    caseDir,
    outDir: path.join(caseDir, 'out'),
    secret: makeCanary('A'),
    special: makeSpecialCanary('B'),
    secrets: [],
    world,
    file: (name) => path.join(caseDir, name),
  };
  ctx.secrets.push(ctx.secret, ctx.special);
  let result;
  try {
    const plan = (await definition.setup(world, ctx)) ?? {};
    for (const [name, content] of Object.entries(plan.files ?? {})) {
      const target = path.join(caseDir, name);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    }
    const envFile = path.join(caseDir, '.env');
    await fs.writeFile(envFile, Object.entries(plan.envFile ?? {}).map(([key, value]) => `${key}=${value}`).join('\n'));
    const args = [];
    if (plan.command) args.push(plan.command);
    if (plan.config !== undefined) {
      const configPath = path.join(caseDir, 'validator.config.json');
      const config = typeof plan.config === 'string' ? plan.config : JSON.stringify({ outputDir: ctx.outDir, ...plan.config }, null, 2);
      await fs.writeFile(configPath, config);
      args.push('--config', configPath);
    }
    if (plan.useEnvFile !== false) args.push('--env-file', envFile);
    args.push(...(plan.args ?? []));
    for (const extra of plan.secrets ?? []) ctx.secrets.push(extra);
    const cli = await runCli({ args, cwd: caseDir, env: plan.env ?? {}, timeoutMs: plan.timeoutMs, cli: plan.cli, nodeArgs: plan.nodeArgs, command: plan.binary });
    result = {
      ...cli,
      args,
      plan,
      outDir: plan.outDir ?? ctx.outDir,
      logs: { docs: [...world.docs.log], api: [...world.api.log], hostile: [...world.hostile.log] },
      maxInFlight: { api: world.api.maxInFlight },
      extraLeakSources: plan.extraLeakSources ?? [],
      leakForms: plan.leakForms ?? [],
      json: (relative) => readJsonIfExists(path.join(plan.outDir ?? ctx.outDir, relative)),
      exists: (relative) => existsSync(path.join(plan.outDir ?? ctx.outDir, relative)),
    };
    await sharedChecks(result, verdict, ctx, definition.checks ?? {});
    await definition.verify(result, verdict, ctx);
  } catch (error) {
    verdict.check('case completed without harness error', false, { actual: String(error?.stack ?? error) });
  } finally {
    await world.close();
  }
  const summary = {
    id: definition.id,
    title: definition.title,
    spec: definition.spec ?? [],
    exitCode: result?.code,
    durationMs: result?.durationMs,
    failures: verdict.failures,
    observations: verdict.observations,
    passed: verdict.passes.map((item) => item.label),
    stdout: result?.stdout?.slice(-4000),
    stderr: result?.stderr?.slice(-4000),
    requests: result && Object.fromEntries(Object.entries(result.logs).map(([name, log]) => [name, log.map((entry) => `${entry.method} ${entry.rawUrl}`)])),
  };
  await fs.writeFile(path.join(caseDir, 'result.json'), JSON.stringify(summary, null, 2));
  return summary;
}
