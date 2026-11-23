import { prose, type ReportText } from '../report-prose.js';
import type { ExtractionCoverageArtifact } from './extraction-coverage.js';

/**
 * The summary lines of the `Extraction coverage` section. Each line names what it counts, so the
 * reader can tell source inputs from discovered operations, and extraction diagnostics from failures.
 */
export function extractionCoverageSummary(
  totals: ExtractionCoverageArtifact['totals'],
): Array<string | ReportText> {
  return [
    prose`Extraction coverage measures how well the validator understood the sources, not whether the API passed. Validation results and release readiness are reported above.`,
    '',
    prose`- Source inputs: **${totals.inputs}** (${totals.inputsWithOperations} yielded at least one operation)`,
    prose`- Inputs with warning or error diagnostics: **${totals.inputsNeedingAttention}** (includes inputs that document no endpoint, such as overview pages)`,
    prose`- Parameter sections of the ${totals.operations} operation(s): **${totals.parameters.complete}** complete, **${totals.parameters.partial}** partial, **${totals.parameters.unavailable}** unavailable`,
    prose`- Response sections of the ${totals.operations} operation(s): **${totals.responses.complete}** complete, **${totals.responses.partial}** partial, **${totals.responses.unavailable}** unavailable`,
    prose`- Documented response field paths: **${totals.responseFields.explicit}** explicit, **${totals.responseFields.structural}** structural, **${totals.responseFields.unresolved}** unresolved`,
    prose`- Reproducible baselines: **${totals.reproducibleBaselines} of ${totals.operations}**`,
  ];
}

const RESULT_TERMS: ReportText[] = [
  prose`- **Validation** is the operation's runtime result. \`pass\`: every executed case passed. \`fail\`: at least one execution contradicted the documented behavior. \`execution-error\`: at least one request could not be completed. \`indeterminate\`: at least one execution could not decide pass or fail. \`not-run\`: no request was executed.`,
  prose`- **Findings** are evidence-backed differences between the documentation and observed responses, by severity.`,
  prose`- **Pending decisions** are questions the validator cannot answer without a person, such as which of two documented shapes is authoritative. They are independent of validation failures: an operation can fail with no pending decisions.`,
  prose`- **Source conflicts** are facts that two sources state differently. They are listed in each endpoint review, reported separately from findings and decisions, and checked by their own readiness gate.`,
  prose`- **Readiness** combines the configured release-readiness gates. \`candidate-ready\`: every gate passed, or passed by approved exception. \`review-required\`: at least one gate needs a person's review. \`blocked\`: at least one gate is blocked. \`Blocking gates\`, where shown, names them; each gate's summary is in [release-readiness.json](release-readiness.json).`,
];

const COVERAGE_TERMS: ReportText[] = [
  prose`- **Source inputs** are the pages, files, or collections read from the configured sources. **Operations** are the method-and-path endpoints discovered in them. An input can document several operations or none.`,
  prose`- **Warning or error diagnostics** report content the validator could not read with confidence, or could not read at all; informational diagnostics are not counted. Overview and index pages often have them because they document no endpoint; [extraction-coverage.json](extraction-coverage.json) lists each input's diagnostics and suggested fixes.`,
  prose`- A section is **complete** when the source documents it in a form the validator read fully, **partial** when it read only part of it or the source does not claim completeness, and **unavailable** when it found none.`,
  prose`- A response field path is **explicit** when the documentation writes it out, such as \`items[].id\`, **structural** when it comes from nesting in the page markup, and **unresolved** when neither shows where the field sits. Unresolved paths are not used to infer undocumented output.`,
  prose`- A **reproducible baseline** is a request the validator could build from documented examples or example values for every required parameter. Probes are compared with it, so an operation without one cannot be fully tested.`,
];

/** The `How to read this report` section: the terms the run review uses, in plain language. */
export function runReviewGuide(
  includeCoverage: boolean,
): Array<string | ReportText> {
  return [
    prose`## How to read this report`,
    '',
    ...RESULT_TERMS,
    ...(includeCoverage ? COVERAGE_TERMS : []),
  ];
}
