import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRunCatalogs } from '../src/output/run-catalogs.js';
import { FINDINGS_CATALOG_SCHEMA_PATH } from '../src/output/artifact-schemas.js';
import { validateArtifact } from '../src/output/artifact-validation.js';
import type { ReportEntry } from '../src/types.js';

function reportEntry(slug: string, endpointPath: string): ReportEntry {
  return {
    slug,
    dir: 'ignored',
    report: {
      operation: { method: 'GET', path: endpointPath },
      findings: [{ id: 'response-type', category: 'response-interface', severity: 'high', summary: 'Type differs.', evidence: ['execution-1'] }],
      decisions: [{ id: 'choose-enum', status: 'pending', question: 'Which values?', resolution: null, evidence: ['documentation'] }],
    },
    openapiInput: {},
  };
}

test('projects findings and decisions with operation context and report links', () => {
  const entries = [reportEntry('get-items', '/items'), reportEntry('get-users', '/users')];
  const catalogs = buildRunCatalogs(entries);

  assert.equal(catalogs.findings.schemaVersion, '1.0.0');
  assert.equal(catalogs.decisions.schemaVersion, '1.0.0');
  assert.deepEqual(catalogs.findings.findings.map((finding) => finding.operationId), ['operation:get:/items', 'operation:get:/users']);
  assert.deepEqual(catalogs.findings.findings.map((finding) => finding.id), ['response-type', 'response-type']);
  assert.equal(catalogs.findings.findings[0].endpointReport, 'endpoints/get-items/report.json');
  assert.equal(catalogs.decisions.decisions[1].endpointReport, 'endpoints/get-users/report.json');
  assert.equal('operationId' in entries[0].report.findings[0], false);
});

test('writes structurally valid empty catalogs', () => {
  assert.deepEqual(buildRunCatalogs([]), {
    findings: { schemaVersion: '1.0.0', findings: [] },
    decisions: { schemaVersion: '1.0.0', decisions: [] },
  });
});

test('validates catalogs projected from compact probe findings', () => {
  const entry = reportEntry('get-items', '/items');
  entry.report.findings = [{
    id: 'enum-limit-7',
    severity: 'medium',
    category: 'enum-validation',
    parameter: 'limit',
    probeValue: 7,
    requestAccepted: true,
    behaviorRelativeToBaseline: 'same-as-baseline',
    summary: 'Undocumented value was accepted.',
    interpretation: 'unknown',
    evidence: ['invalid-enum-limit-7'],
  }];
  const catalogs = buildRunCatalogs([entry]);

  assert.deepEqual(validateArtifact(FINDINGS_CATALOG_SCHEMA_PATH, catalogs.findings), []);
});
