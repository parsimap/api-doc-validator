import test from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs } from '../src/config.js';

test('supports repeatable explicit page selection', () => {
  const args = parseArgs(['--page', '/docs/a/', '--page', 'https://docs.example.test/docs/b/']);
  assert.deepEqual(args.pages, ['/docs/a/', 'https://docs.example.test/docs/b/']);
});

test('--all clears explicit page selection for site crawl mode', () => {
  const args = parseArgs(['--page', '/docs/a/', '--all']);
  assert.equal(args.allSite, true);
  assert.deepEqual(args.pages, []);
});
