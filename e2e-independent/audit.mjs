import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { SUITE, json, digest } from './harness.mjs';
import { cases } from './catalog.mjs';
import { classifyCaseFailures } from './triage.mjs';

const label = process.argv
  .find((value) => value.startsWith('--label='))
  ?.slice(8);
if (!label || !/^[A-Za-z0-9._-]+$/.test(label))
  throw new Error('A safe existing run label is required');
const runDir = path.join(SUITE, '.runs', label);
const optionalJson = async (file, fallback = null) => {
  try {
    return await json(file);
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
};

const summary = await json(path.join(runDir, 'summary.json'));
const map = await json(path.join(SUITE, 'known-findings.json'));
const triage = classifyCaseFailures(summary.results, map.cases);
const plan = await readFile(path.join(SUITE, 'PLAN.md'), 'utf8');
const groups = [...plan.matchAll(/^\| (IA-\d{3}) \| ([^|]+) \|/gm)].map(
  (match) => ({ id: match[1], promise: match[2].trim() }),
);
const library = await json(path.join(runDir, 'library-conformance.json'));
const selftest = await json(path.join(runDir, 'selftest.json'));
const libraryLog = await readFile(
  path.join(SUITE, '.runs', `${label}-library.log`),
  'utf8',
);
const gates = await json(path.join(SUITE, '.runs', `${label}-gates.json`));
const packageReceipt = await json(
  path.join(SUITE, '.runs', `${label}-consumer`, 'results.json'),
);
const supplemental = await optionalJson(
  path.join(SUITE, '.runs', 'supplemental-results.json'),
);
const mutation = await optionalJson(
  path.join(SUITE, '.runs', 'mutation-result.json'),
);

const libraryFailures = [...libraryLog.matchAll(/^not ok \d+ - (.+)$/gm)].map(
  (match) => match[1],
);
const unknownLibraryFailures = libraryFailures.filter(
  (name) => !map.libraryCases[name],
);
const unexpectedlyPassingLibrary = Object.keys(map.libraryCases).filter(
  (name) => !libraryFailures.includes(name),
);
const missingCaseExecutions = cases
  .filter(
    (definition) =>
      !summary.results.some((result) => result.id === definition.id),
  )
  .map((definition) => definition.id);
const environmentProblems = summary.results
  .filter((result) => ['harness-error', 'unavailable'].includes(result.status))
  .map((result) => ({ case: result.id, status: result.status }));
const packagePassed =
  packageReceipt.length === 3 &&
  packageReceipt.every((check) => check.exit === 0);
const rows = groups.map((group) => {
  const results = summary.results.filter((result) => result.group === group.id);
  return {
    ...group,
    cases: results.length,
    pass: results.filter((result) => result.status === 'pass').length,
    fail: results.filter((result) => result.status === 'fail').length,
    harnessErrors: results.filter((result) =>
      ['harness-error', 'unavailable'].includes(result.status),
    ).length,
    external:
      group.id === 'IA-076'
        ? 'clean packed-consumer install, runtime and type checks'
        : group.id === 'IA-077'
          ? '14 public API/conformance/projection tests'
          : null,
  };
});
const groupsWithoutEvidence = rows
  .filter((row) => !row.cases && !row.external)
  .map((row) => row.id);

const coverage = [
  '# Independent acceptance coverage',
  `Target: ${summary.environment.commit}; ${summary.environment.runtime}; ${summary.environment.os}.`,
  `Run: ${label}.`,
  `CLI sub-cases: ${summary.total}; pass ${summary.counts.pass}; fail ${summary.counts.fail}; harness errors ${summary.counts['harness-error']}; unavailable ${summary.counts.unavailable}.`,
  '',
  'This is observed coverage, not a claim that one sample exhausts every input combination. The approved plan defines scope; runtime/OS and operational limits are listed below.',
  '',
  '| Group | Promise | CLI cases | Passed | Failed | Harness/environment | Other evidence |',
  '| --- | --- | ---: | ---: | ---: | ---: | --- |',
  ...rows.map(
    (row) =>
      `| ${row.id} | ${row.promise.replaceAll('|', '/')} | ${row.cases} | ${row.pass} | ${row.fail} | ${row.harnessErrors} | ${row.external ?? ''} |`,
  ),
  '',
  '## Explicit limits',
  '',
  '- Real third-party APIs, production TLS/auth infrastructure and browser execution are excluded. All application traffic uses loopback fixtures.',
  '- Remote-to-local refusal is evidenced by diagnostics and absence of imported canary facts; operating-system file-read auditing is not available.',
  '- Reference-document root counting is observed separately because the reviewed docs do not precisely state whether maxDocuments includes the root. Bounded external acquisition is still asserted.',
  '- Unsupported encodings, single-brace noncredential built-in templates, and incompletely specified exit/retry-status semantics remain observations rather than invented failure oracles.',
  '- Determinism comparison covers complete planning and resolved JSON contracts with explicit runtime source/evidence identity mapping. It does not claim byte-identical debug files, Markdown or timestamps.',
  '- In-process plugin sandboxing and Phase 5 browser/stateful/body-serialization strategies remain documented limitations.',
  '- Library conformance helpers are verified at their public boundary; those checks are distinct from the CLI end-to-end runs.',
  '',
];
const observations = summary.results.flatMap((result) =>
  result.assertions
    .filter((assertion) => assertion.status === 'observation')
    .map((assertion) => ({ case: result.id, ...assertion })),
);
const audit = {
  label,
  environment: summary.environment,
  counts: summary.counts,
  caseCount: summary.total,
  ...triage,
  missingCaseExecutions,
  environmentProblems,
  unknownLibraryFailures,
  unexpectedlyPassingLibrary,
  packagePassed,
  packageReceipt,
  selftest,
  supplemental,
  mutation,
  groupsWithoutEvidence,
  gates,
  libraryChecks: library.checks.map((check) => ({
    name: check.name,
    passed: check.passed,
    thrown: check.thrown,
  })),
  libraryLogDigest: digest(libraryLog),
  observations,
};
await writeFile(
  path.join(runDir, 'audit.json'),
  JSON.stringify(audit, null, 2),
);

const report = [
  '# Independent acceptance results',
  `Product commit: ${summary.environment.commit}.`,
  `${summary.environment.runtime}; ${summary.environment.os}; ${summary.environment.arch}.`,
  `Full invocation: ./e2e-independent/run-all.ps1 -Label ${label}.`,
  '',
  `Independent CLI suite: **${summary.total} cases: ${summary.counts.pass} pass, ${summary.counts.fail} known or unexpected failures, ${summary.counts['harness-error']} harness errors, ${summary.counts.unavailable} unavailable**.`,
  '',
  `Known assertion failures: ${triage.knownFailing.reduce((count, item) => count + item.failures.length, 0)}.`,
  `Unexpected assertion failures: ${triage.unknownFailures.reduce((count, item) => count + item.failures.length, 0) + triage.unexpectedFailures.reduce((count, item) => count + item.failures.length, 0)}.`,
  `Expected known assertions now passing: ${triage.missingExpectedFailures.reduce((count, item) => count + item.failures.length, 0)}.`,
  `Missing case executions: ${missingCaseExecutions.length}.`,
  `Harness/environment problems: ${environmentProblems.length}.`,
  `Unknown library failures: ${unknownLibraryFailures.length}.`,
  `Expected library failures now passing: ${unexpectedlyPassingLibrary.length}.`,
  `Packed clean consumer: ${packagePassed ? 'passed' : 'failed'}.`,
  '',
  'Known product failures remain visible and are accepted only when the case, assertion name and normative source match known-findings.json. Additional failures in a known case fail the audit.',
];
const coverageText = coverage.join('\n');
const reportText = report.join('\n') + '\n';
await writeFile(path.join(runDir, 'COVERAGE.md'), coverageText);
await writeFile(path.join(runDir, 'REPORT.md'), reportText);

const failed =
  triage.unknownFailures.length ||
  triage.unexpectedFailures.length ||
  triage.missingExpectedFailures.length ||
  missingCaseExecutions.length ||
  environmentProblems.length ||
  unknownLibraryFailures.length ||
  unexpectedlyPassingLibrary.length ||
  !packagePassed ||
  groupsWithoutEvidence.length;
console.log(
  JSON.stringify({
    label,
    counts: summary.counts,
    knownFailures: triage.knownFailing.map((item) => item.case),
    unknownFailures: triage.unknownFailures.map((item) => item.case),
    unexpectedFailures: triage.unexpectedFailures.map((item) => item.case),
    missingExpectedFailures: triage.missingExpectedFailures.map(
      (item) => item.case,
    ),
    missingCaseExecutions,
    environmentProblems,
    unknownLibraryFailures,
    unexpectedlyPassingLibrary,
    packagePassed,
    groupsWithoutEvidence,
  }),
);
if (failed) process.exitCode = 1;
