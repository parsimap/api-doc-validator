import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => fs.readFile(`${repository}${file}`, 'utf8');

/** Rows of the first markdown table after a heading or lead-in line. */
function tableAfter(markdown: string, marker: string): string[][] {
  const start = markdown.indexOf(marker);
  assert.ok(start >= 0, `missing ${marker}`);
  const lines = markdown.slice(start).split(/\r?\n/);
  const first = lines.findIndex((line) => line.startsWith('|'));
  const rows: string[][] = [];
  for (const line of lines.slice(first + 2)) {
    if (!line.startsWith('|')) break;
    rows.push(
      line
        .split('|')
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
  }
  return rows;
}

function symbol(cell: string): string {
  return cell.replace(/^`|`$/g, '');
}

test('every documented runtime export resolves from the package root, and nothing undocumented does', async () => {
  const reference = await read('docs/extension-api.md');
  const documented = tableAfter(reference, '## Package root exports').map(
    ([name, kind]) => [symbol(name), kind] as const,
  );
  const root = (await import('@parsi_map/api-doc-validator')) as Record<
    string,
    unknown
  >;
  for (const [name, kind] of documented) {
    assert.ok(name in root, `${name} is documented but not exported`);
    const value = root[name];
    if (kind === 'function') assert.equal(typeof value, 'function', name);
    if (kind === 'class') assert.match(String(value), /^class /, name);
    if (kind === 'schema')
      assert.equal(typeof (value as { $id?: unknown }).$id, 'string', name);
    if (kind === 'constant') assert.notEqual(typeof value, 'function', name);
  }
  assert.deepEqual(
    Object.keys(root).sort(),
    documented.map(([name]) => name).sort(),
  );
});

test('every documented type is exported from the package root, and nothing undocumented is', async () => {
  const reference = await read('docs/extension-api.md');
  const documented = tableAfter(
    reference,
    'Types exported from the package root',
  )
    .map(([name]) => symbol(name))
    .sort();
  const index = await read('src/index.ts');
  const exported = new Set<string>();
  for (const [, inline] of index.matchAll(
    /\btype ([A-Z][A-Za-z]+)\b(?=[,\s}])/g,
  ))
    exported.add(inline);
  for (const [, block] of index.matchAll(/export type \{([^}]+)\}/g))
    for (const name of block
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean))
      exported.add(name);
  assert.deepEqual([...exported].sort(), documented);
});

test('the example plugin uses nothing but the package root and Node built-ins', async () => {
  const source = await read('examples/plugins/acme/plugin.mjs');
  const specifiers = [
    ...source.matchAll(
      /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g,
    ),
  ].map((match) => match[1] ?? match[2]);
  assert.ok(specifiers.includes('@parsi_map/api-doc-validator'));
  for (const specifier of specifiers)
    assert.ok(
      specifier === '@parsi_map/api-doc-validator' ||
        specifier.startsWith('node:'),
      `example plugin imports ${specifier}`,
    );
});

test('the package root is the only export path', async () => {
  const manifest = JSON.parse(await read('package.json')) as {
    exports: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(manifest.exports).sort(), [
    '.',
    './package.json',
  ]);
});
