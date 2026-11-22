import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prose } from '../src/report-prose.js';
import { redactString } from '../src/redact.js';
import { writeText } from '../src/output/write.js';
import {
  buildRunReview,
  type RunReviewInput,
} from '../src/output/run-review.js';
import { reviewMarkdown } from '../src/report.js';

const runReviewInput = {
  inventory: { schemaVersion: '1.1.0', operations: [] },
  readiness: {
    schemaVersion: '1.2.0',
    outcome: 'candidate-ready',
    summary: '',
    configuration: { gates: [], exceptions: 0 },
    operations: [],
    unusedExceptions: [],
  },
  findings: { schemaVersion: '2.0.0', findings: [] },
  decisions: { schemaVersion: '2.0.0', decisions: [] },
  crawl: {
    pages: [],
    failures: [],
    truncated: false,
    mode: 'selected-pages',
    stats: {},
  },
} as unknown as RunReviewInput;

test('report files keep validator wording but redact a short secret inside source text', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'report-prose-'));
  try {
    await writeText(
      path.join(dir, 'run-review.md'),
      buildRunReview(runReviewInput),
      ['test'],
    );
    const runReview = await fs.readFile(
      path.join(dir, 'run-review.md'),
      'utf8',
    );
    assert.match(
      runReview,
      /- Indeterminate or untested operations: \*\*0\*\*/,
    );
    assert.doesNotMatch(runReview, /\[REDACTED\]/);

    // A source-derived description is interpolated content, not report wording.
    await writeText(
      path.join(dir, 'review.md'),
      reviewMarkdown(
        {
          parameters: [
            { name: 'mode', in: 'query', description: 'testing untested' },
          ],
        },
        {},
      ),
      ['test'],
    );
    const review = await fs.readFile(path.join(dir, 'review.md'), 'utf8');
    assert.match(review, /\| \[REDACTED\]ing un\[REDACTED\]ed \|/);
    assert.doesNotMatch(review, /testing/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('report wording protects only a short secret it wholly contains', () => {
  const text = prose`- Rows examined: **${'4'}**`;
  assert.equal(text, '- Rows examined: **4**');
  // Inside the wording: kept.
  assert.equal(redactString(text, ['amin'], 'report'), text);
  // Reaching from the wording into the interpolated value: removed.
  assert.equal(
    redactString(text, ['**4'], 'report'),
    '- Rows examined: [REDACTED]**',
  );
  // The value alone is never wording.
  assert.equal(
    redactString(prose`- Mode: ${'testing'}`, ['test'], 'report'),
    '- Mode: [REDACTED]ing',
  );
  // Long secrets and other contexts keep the strict rule.
  assert.equal(
    redactString(text, ['examined'], 'report'),
    '- Rows [REDACTED]: **4**',
  );
  assert.equal(redactString(text, ['amin']), '- Rows ex[REDACTED]ed: **4**');
});

test('untagged report text keeps strict redaction', () => {
  assert.equal(
    redactString('Indeterminate or untested items', ['test'], 'report'),
    'Indeterminate or un[REDACTED]ed items',
  );
});
