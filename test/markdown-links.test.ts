import test from 'node:test';
import assert from 'node:assert/strict';
import { packageLink } from '../src/output/markdown-links.js';

test('links a package-relative file with its path as the label', () => {
  assert.equal(
    packageLink('evidence/documented-example-1.json'),
    '[evidence/documented-example-1.json](evidence/documented-example-1.json)',
  );
  assert.equal(packageLink('report.json', 'report'), '[report](report.json)');
});

test('encodes each path segment and escapes the label', () => {
  assert.equal(
    packageLink('evidence/a b(1).json', 'a [b]'),
    '[a \\[b\\]](evidence/a%20b%281%29.json)',
  );
});

test('never links outside the package', () => {
  for (const target of [
    '../secrets.json',
    'evidence/../../x.json',
    '/etc/passwd',
    'https://example.test/x.json',
    'javascript:alert(1)',
    'evidence//x.json',
    'C:\\x.json',
  ])
    assert.equal(packageLink(target), `\`${target}\``, target);
  assert.equal(packageLink(undefined), '');
  assert.equal(packageLink(''), '');
});
