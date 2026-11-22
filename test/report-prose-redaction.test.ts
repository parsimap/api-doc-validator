import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { joinReport, prose } from '../src/report-prose.js';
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

    // A source-derived finding summary that repeats the exact wording is still redacted.
    await writeText(
      path.join(dir, 'run-review-finding.md'),
      buildRunReview({
        ...runReviewInput,
        findings: {
          schemaVersion: '2.0.0',
          findings: [
            {
              severity: 'high',
              operationId: 'op',
              reportId: 'F1',
              summary: '- Indeterminate or untested operations: **0**',
              category: 'contract',
              endpointReport: 'endpoints/op/review.md',
            },
          ],
        },
      } as unknown as RunReviewInput),
      ['test'],
    );
    const withFinding = await fs.readFile(
      path.join(dir, 'run-review-finding.md'),
      'utf8',
    );
    assert.match(
      withFinding,
      /^- Indeterminate or untested operations: \*\*0\*\*$/m,
    );
    assert.match(
      withFinding,
      /F1:\*\* - Indeterminate or un\[REDACTED\]ed operations: \*\*0\*\*/,
    );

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
  const report = (secrets: string[]) =>
    redactString(text.text, secrets, 'report', text.trusted);
  assert.equal(text.text, '- Rows examined: **4**');
  // Inside the wording: kept.
  assert.equal(report(['amin']), text.text);
  // Reaching from the wording into the interpolated value: removed.
  assert.equal(report(['**4']), '- Rows examined: [REDACTED]**');
  // The value alone is never wording.
  const mode = prose`- Mode: ${'testing'}`;
  assert.equal(
    redactString(mode.text, ['test'], 'report', mode.trusted),
    '- Mode: [REDACTED]ing',
  );
  // Long secrets and other contexts keep the strict rule.
  assert.equal(report(['examined']), '- Rows [REDACTED]: **4**');
  assert.equal(
    redactString(text.text, ['amin'], 'content', text.trusted),
    '- Rows ex[REDACTED]ed: **4**',
  );
});

test('trust follows the position where wording was written, not equal text elsewhere', () => {
  const wording = prose`- Indeterminate or untested operations: **${0}**`;
  // Source text that repeats the exact wording gains no protection.
  const report = joinReport(
    [
      wording,
      'source description: - Indeterminate or untested operations: **999**',
    ],
    '\n',
  );
  assert.equal(
    redactString(report.text, ['test'], 'report', report.trusted),
    '- Indeterminate or untested operations: **0**\n' +
      'source description: - Indeterminate or un[REDACTED]ed operations: **999**',
  );
  // Earlier replacements shift the wording; its spans move with it.
  const shifted = joinReport(['Bearer abcdefgh', wording], ' ');
  assert.equal(
    redactString(shifted.text, ['test'], 'report', shifted.trusted),
    'Bearer [REDACTED] - Indeterminate or untested operations: **0**',
  );
  const long = joinReport(['secretvalue', wording], ' ');
  assert.equal(
    redactString(long.text, ['test', 'secretvalue'], 'report', long.trusted),
    '[REDACTED] - Indeterminate or untested operations: **0**',
  );
});

test('untagged report text keeps strict redaction', () => {
  assert.equal(
    redactString('Indeterminate or untested items', ['test'], 'report'),
    'Indeterminate or un[REDACTED]ed items',
  );
});
