import fs from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve('src');
const baselinePath = path.resolve('quality', 'folder-cycles.baseline.json');
const files = (await fs.readdir(root, { recursive: true }))
  .filter((file) => file.endsWith('.ts'))
  .map((file) => path.resolve(root, file));
const known = new Set(files.map((file) => file.replace(/\.ts$/, '')));

function group(file) {
  const relative = path.relative(root, file).replaceAll('\\', '/');
  const parts = relative.split('/');
  return parts.length > 1 ? parts[0] : parts[0].replace(/\.ts$/, '');
}

function targetFile(source, specifier) {
  const resolved = path.resolve(path.dirname(source), specifier);
  const withoutExtension = resolved.replace(/\.(?:js|ts)$/, '');
  if (known.has(withoutExtension)) return `${withoutExtension}.ts`;
  if (known.has(path.join(withoutExtension, 'index')))
    return path.join(withoutExtension, 'index.ts');
  return undefined;
}

const imports = [];
for (const source of files) {
  const text = await fs.readFile(source, 'utf8');
  const pattern =
    /\b(?:import|export)\s+(?!type\b)(?:[\s\S]*?\sfrom\s*)?['"](\.[^'"]+)['"]/g;
  for (const match of text.matchAll(pattern)) {
    const target = targetFile(source, match[1]);
    if (!target) continue;
    imports.push({
      source: group(source),
      target: group(target),
      sourceFile: path.relative(root, source).replaceAll('\\', '/'),
      targetFile: path.relative(root, target).replaceAll('\\', '/'),
    });
  }
}

const groups = [...new Set(files.map(group))].sort();
const graph = new Map(groups.map((name) => [name, new Set()]));
for (const edge of imports)
  if (edge.source !== edge.target) graph.get(edge.source).add(edge.target);

let sequence = 0;
const indices = new Map();
const low = new Map();
const stack = [];
const onStack = new Set();
const components = [];
function visit(node) {
  indices.set(node, sequence);
  low.set(node, sequence++);
  stack.push(node);
  onStack.add(node);
  for (const next of graph.get(node)) {
    if (!indices.has(next)) {
      visit(next);
      low.set(node, Math.min(low.get(node), low.get(next)));
    } else if (onStack.has(next)) {
      low.set(node, Math.min(low.get(node), indices.get(next)));
    }
  }
  if (low.get(node) !== indices.get(node)) return;
  const component = [];
  while (stack.length) {
    const member = stack.pop();
    onStack.delete(member);
    component.push(member);
    if (member === node) break;
  }
  components.push(component.sort());
}
for (const name of groups) if (!indices.has(name)) visit(name);

const cyclic = components.filter(
  (component) =>
    component.length > 1 || graph.get(component[0]).has(component[0]),
);
const componentByGroup = new Map(
  cyclic.flatMap((component, index) => component.map((name) => [name, index])),
);
const closingImports = imports.filter(
  ({ source, target }) =>
    source !== target &&
    componentByGroup.has(source) &&
    componentByGroup.get(source) === componentByGroup.get(target),
);
const current = {
  closingImports: closingImports.length,
  cyclicGroups: [
    ...new Set(
      closingImports.flatMap(({ source, target }) => [source, target]),
    ),
  ].sort(),
};

if (process.argv.includes('--details')) {
  for (const component of cyclic) {
    console.log(`cycle: ${component.join(' -> ')}`);
    for (const edge of closingImports.filter(({ source }) =>
      component.includes(source),
    ))
      console.log(`  ${edge.sourceFile} -> ${edge.targetFile}`);
  }
}

if (process.argv.includes('--update')) {
  await fs.writeFile(baselinePath, `${JSON.stringify(current, null, 2)}\n`);
  console.log(
    `Folder-cycle baseline updated: ${current.closingImports} closing runtime imports across ${current.cyclicGroups.length} groups.`,
  );
  process.exit(0);
}

const baseline = JSON.parse(await fs.readFile(baselinePath, 'utf8'));
if (current.closingImports > baseline.closingImports) {
  console.error(
    `Folder cycles regressed: ${current.closingImports} closing runtime imports (baseline ${baseline.closingImports}).`,
  );
  process.exit(1);
}
console.log(
  `Folder cycles: ${current.closingImports} closing runtime imports across ${current.cyclicGroups.length} groups (baseline ${baseline.closingImports}).`,
);
