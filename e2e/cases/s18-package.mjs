// S18: a user installs the packed package into an empty project and uses it.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { widgetsWorld } from '../lib/fixtures.mjs';
import { REPO_ROOT } from '../lib/harness.mjs';
import { operationOutputs } from '../lib/outputs.mjs';

const exec = promisify(execFile);
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (args, cwd) => exec(npm, args, { cwd, shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000 });

export default [
  {
    id: 'S18-pack-install',
    title: 'npm pack → install in an empty project (path with spaces and non-ASCII) → run the installed CLI and import the package root',
    spec: ['package.json bin/exports/files', 'README#verification (test:package)', 'docs/extension-api.md (package-root imports)'],
    timeoutMs: 15 * 60_000,
    async setup(w, ctx) {
      const packDir = ctx.file('pack');
      const consumer = ctx.file('consumer dir ü');
      await fs.mkdir(packDir, { recursive: true });
      await fs.mkdir(consumer, { recursive: true });
      const { stdout } = await run(['pack', '--pack-destination', packDir, '--silent'], REPO_ROOT);
      const tarball = path.join(packDir, stdout.trim().split(/\r?\n/).at(-1));
      await fs.writeFile(path.join(consumer, 'package.json'), JSON.stringify({ name: 'e2e-consumer', version: '1.0.0', private: true, type: 'module' }));
      await run(['install', tarball, '--prefer-offline', '--no-audit', '--no-fund', '--silent'], consumer);
      ctx.consumer = consumer;
      const bin = path.join(consumer, 'node_modules', '.bin', process.platform === 'win32' ? 'api-doc-validator.cmd' : 'api-doc-validator');
      return { config: widgetsWorld(w, ctx), envFile: { API_KEY: ctx.secret }, binary: `"${bin}"`, timeoutMs: 120_000 };
    },
    async verify(result, v, ctx) {
      v.equal('installed CLI exit code', result.code, 0, 'package.json bin');
      const [op] = await operationOutputs(result);
      v.equal('installed CLI validated the operation', [...new Set(op?.report?.executions?.map((execution) => execution.result?.overall))], ['pass']);
      const probe = path.join(ctx.consumer, 'probe.mjs');
      await fs.writeFile(probe, "import * as api from 'api-doc-validator';\nconsole.log(JSON.stringify(Object.keys(api).sort()));\n");
      const imported = await exec(process.execPath, [probe], { cwd: ctx.consumer }).then((out) => JSON.parse(out.stdout)).catch((error) => String(error));
      for (const name of ['definePlugin', 'defineDocumentationAdapter', 'defineEvidenceProvider', 'createSourceDescriptor', 'declaredContractEvidence']) {
        v.includes(`package root exports ${name}`, Array.isArray(imported) ? imported : [], name, 'docs/extension-api.md');
      }
      const packaged = await fs.readdir(path.join(ctx.consumer, 'node_modules', 'api-doc-validator')).catch(() => []);
      v.equal('no test or source files shipped', packaged.filter((name) => ['src', 'test', 'e2e', '.github'].includes(name)), [], 'package.json files');
      const dist = await fs.readdir(path.join(ctx.consumer, 'node_modules', 'api-doc-validator', 'dist')).catch(() => []);
      v.observe('shipped dist entries', dist);
    },
  },
];
