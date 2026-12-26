import { build } from 'esbuild';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// npm only applies overrides in the root project. Ship the parser we test
// so consumers also get the patched css-what, parse5 and domutils versions.
const adapter = resolve('scripts/domutils-compat.mjs');
const { metafile } = await build({
  entryPoints: ['cheerio'],
  // Cheerio's browser export provides load() without its HTTP client.
  platform: 'browser',
  format: 'esm',
  target: 'node22',
  bundle: true,
  metafile: true,
  outfile: 'dist/vendor/cheerio.js',
  plugins: [
    {
      name: 'domutils-compat',
      setup(builder) {
        builder.onResolve({ filter: /^domutils$/ }, ({ importer }) => {
          if (importer !== adapter) return { path: adapter };
        });
      },
    },
  ],
});

// Keep the attribution for each version, including nested dependencies.
const roots = new Set();
for (const input of Object.keys(metafile.inputs)) {
  const root = input.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
  if (root) roots.add(root);
}
const notices = new Set();
for (const root of [...roots].sort()) {
  const { name, version } = JSON.parse(
    await readFile(`${root}/package.json`, 'utf8'),
  );
  const license = (await readdir(root)).find((file) =>
    /^licen[cs]e(\.|$)/i.test(file),
  );
  // boolbase 1.0.0 omits its ISC file. Keep the upstream license from
  // https://github.com/fb55/boolbase/blob/master/LICENSE for that version.
  const file = license
    ? `${root}/${license}`
    : `scripts/licenses/${name}-${version}.txt`;
  const text = await readFile(file, 'utf8');
  notices.add(`${name}@${version}\n\n${text.trim()}`);
}
await writeFile(
  'dist/vendor/THIRD-PARTY-NOTICES.txt',
  [...notices].sort().join('\n\n') + '\n',
);
