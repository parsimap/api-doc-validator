import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';

const run = promisify(execFile);
const repository = fileURLToPath(new URL('../../', import.meta.url));

test(
  'packed package works from a clean consumer directory with difficult paths',
  { timeout: 120_000 },
  async (t) => {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), 'validator package مصرف کننده '),
    );
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const archiveDirectory = await fs.mkdtemp(
      path.join(os.tmpdir(), 'validator-packed-'),
    );
    t.after(() => fs.rm(archiveDirectory, { recursive: true, force: true }));
    const consumer = path.join(root, 'clean consumer پروژه');
    await fs.mkdir(consumer, { recursive: true });
    const env = {
      ...process.env,
      npm_config_audit: 'false',
      npm_config_fund: 'false',
    };
    const packEnv = { ...env, npm_config_cache: path.join(root, 'pack cache') };
    const npmCli = process.env.npm_execpath;
    assert.ok(npmCli, 'npm_execpath is required for the package smoke test');

    const packed = await run(
      process.execPath,
      [npmCli, 'pack', '--json', '--pack-destination', archiveDirectory],
      { cwd: repository, env: packEnv, timeout: 60_000 },
    );
    const packResult = (
      JSON.parse(packed.stdout) as Array<{
        filename: string;
        files: Array<{ path: string }>;
      }>
    )[0];
    const archiveName = packResult.filename;
    // Only runtime code ships: compiled tests stay out of the package.
    assert.deepEqual(
      packResult.files
        .filter(
          (file) =>
            file.path.startsWith('dist/') &&
            !file.path.startsWith('dist/src/') &&
            !file.path.startsWith('dist/vendor/'),
        )
        .map((file) => file.path),
      [],
    );
    assert.ok(packResult.files.some((file) => file.path === 'dist/src/cli.js'));
    await fs.writeFile(
      path.join(consumer, 'package.json'),
      JSON.stringify({
        name: 'validator-consumer',
        private: true,
        type: 'module',
      }),
    );
    const modules = path.join(consumer, 'node_modules');
    const installed = path.join(modules, '@parsi_map', 'api-doc-validator');
    const extracted = path.join(archiveDirectory, 'extracted');
    await fs.mkdir(extracted, { recursive: true });
    await run(
      'tar',
      [
        '-xzf',
        archiveName,
        '-C',
        path.basename(extracted),
        '--strip-components=1',
      ],
      { cwd: archiveDirectory, env, timeout: 30_000 },
    );
    await fs.mkdir(path.dirname(installed), { recursive: true });
    await fs.rename(extracted, installed);
    const manifest = JSON.parse(
      await fs.readFile(path.join(installed, 'package.json'), 'utf8'),
    ) as {
      name: string;
      version: string;
      private?: boolean;
      publishConfig?: { access: string };
      dependencies: Record<string, string>;
    };
    assert.equal(manifest.name, '@parsi_map/api-doc-validator');
    assert.notEqual(manifest.private, true);
    assert.equal(manifest.publishConfig?.access, 'public');
    for (const dependency of Object.keys(manifest.dependencies)) {
      const target = path.join(modules, dependency);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.symlink(
        path.join(repository, 'node_modules', dependency),
        target,
        'junction',
      );
    }

    for (const required of [
      'dist/src/index.js',
      'dist/src/index.d.ts',
      'dist/src/cli.js',
      'dist/src/output/artifact-schemas.js',
      'dist/vendor/THIRD-PARTY-NOTICES.txt',
      'examples/plugins/acme/plugin.mjs',
    ]) {
      assert.equal(
        await fs.stat(path.join(installed, required)).then(
          () => true,
          () => false,
        ),
        true,
        required,
      );
    }
    const rootModule = await import(
      pathToFileURL(path.join(installed, 'dist', 'src', 'index.js')).href
    );
    assert.equal(typeof rootModule.definePlugin, 'function');
    const plugin = await import(
      pathToFileURL(
        path.join(installed, 'examples', 'plugins', 'acme', 'plugin.mjs'),
      ).href
    );
    assert.equal(plugin.default?.name, 'acme-validator-plugin');

    await fs.writeFile(
      path.join(consumer, 'index.ts'),
      `import { definePlugin, type ValidatorPlugin } from '@parsi_map/api-doc-validator';\nconst plugin: ValidatorPlugin = definePlugin({ name: 'consumer', version: '1.0.0', apiVersion: '1.0', provides: [], setup: () => ({}) });\nvoid plugin;\n`,
    );
    await fs.writeFile(
      path.join(consumer, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          target: 'ES2022',
          strict: true,
          noEmit: true,
          types: [],
        },
        include: ['index.ts'],
      }),
    );
    await run(
      process.execPath,
      [
        path.join(repository, 'node_modules', 'typescript', 'bin', 'tsc'),
        '-p',
        path.join(consumer, 'tsconfig.json'),
      ],
      { cwd: consumer, env, timeout: 30_000 },
    );

    const contract = path.join(consumer, 'manual contract.json');
    await fs.writeFile(
      contract,
      JSON.stringify({
        schemaVersion: '1.0.0',
        operations: [{ endpoint: { method: 'GET', path: '/v1/ping' } }],
      }),
    );
    const makeConfig = (outputDir: string, location: string) => ({
      outputDir,
      dryRun: true,
      apiBaseUrl: 'https://api.example.test/',
      sources: [{ id: 'manual', kind: 'manual/contract', location }],
    });
    const relativeOutput = 'relative output';
    await fs.writeFile(
      path.join(consumer, 'relative config.json'),
      JSON.stringify(makeConfig(relativeOutput, './manual contract.json')),
    );
    const cli = path.join(installed, 'dist', 'src', 'cli.js');
    const version = await run(process.execPath, [cli, '--version'], {
      cwd: consumer,
      env,
      timeout: 30_000,
    });
    assert.equal(version.stdout.trim(), manifest.version);
    await run(process.execPath, [cli, '--config', 'relative config.json'], {
      cwd: consumer,
      env,
      timeout: 60_000,
    });
    assert.equal(
      JSON.parse(
        await fs.readFile(
          path.join(consumer, relativeOutput, 'manifest.json'),
          'utf8',
        ),
      ).execution.mode,
      'dry-run',
    );

    const absoluteOutput = path.join(consumer, 'absolute output خروجی');
    const absoluteConfig = path.join(consumer, 'absolute config.json');
    await fs.writeFile(
      absoluteConfig,
      JSON.stringify(makeConfig(absoluteOutput, contract)),
    );
    await run(process.execPath, [cli, '--config', absoluteConfig], {
      cwd: os.tmpdir(),
      env,
      timeout: 60_000,
    });
    const outputManifest = JSON.parse(
      await fs.readFile(path.join(absoluteOutput, 'manifest.json'), 'utf8'),
    ) as {
      execution: { mode: string };
      tool: { name: string; version: string };
    };
    assert.equal(outputManifest.execution.mode, 'dry-run');
    assert.deepEqual(outputManifest.tool, {
      name: manifest.name,
      version: manifest.version,
    });
    const integrity = (await import(
      pathToFileURL(
        path.join(installed, 'dist', 'src', 'output', 'package-integrity.js'),
      ).href
    )) as {
      validateOutputPackageReferences: (
        directory: string,
      ) => Promise<unknown[]>;
    };
    assert.deepEqual(
      await integrity.validateOutputPackageReferences(absoluteOutput),
      [],
    );
  },
);
