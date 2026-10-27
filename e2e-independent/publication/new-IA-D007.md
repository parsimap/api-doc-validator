# [S3 low] Architecture's current limitations still describe implemented features as unavailable

Status: frozen independent draft; not published. Class: documentation defect. Severity: S3. Evidence: ranked migration documents and the independent plugin, override, inspection and artifact cases.

## Summary

`ARCHITECTURE_AND_ROADMAP.md` says it describes the project as it exists today, but its “Current public-use limitations” section still lists several Phase 1–4 features as absent. The migration guides mark these delivered, the dedicated references document them, and the independent runs exercise them successfully. Readers of the architecture overview receive contradictory current-state guidance.

## Scenario

A maintainer evaluates whether they can extend the validator, inspect extraction, rescue a page with an override, or consume a published contract schema before choosing an integration approach.

## Environment

Documentation/product commit `49d1cb8ed3e21662d16453fc473cdf525b99e41c`; Node `v24.19.0`; Windows `10.0.26200.7840`, x64. Independent cases include IA-013-url-rescue, IA-052/053, IA-054, IA-065–074 and IA-077. No existing issue history or prior acceptance material read.

## Steps to reproduce

1. Read the architecture document's introductory purpose and **Current public-use limitations** section.
2. Compare the statements that overrides cannot rescue rejected pages, no published normalized-contract schema exists, no supported plugin API/conformance suite exists, and no diagnostic command exists with:
   - Phase 2 migration **Status** and **Exit criteria** for explicit corrections, inspection and artifacts;
   - Phase 4 migration **Status**, **Exit criteria**, and **Known limitations**;
   - `docs/extension-api.md` and README inspection/output references.
3. Run the independent override-rescue, inspect, schema and public plugin/conformance controls to confirm these are implemented capabilities rather than only roadmap proposals.

## Expected behaviour

The architecture document's **Purpose** says: “This document describes the project as it exists today”. The higher-ranked migration guides mark the relevant work implemented. Current limitations should identify actual remaining limits, or explicitly label the list as a historical pre-migration baseline.

## Actual behaviour

Under the heading “Current public-use limitations,” the document still says there is no supported third-party plugin API/conformance suite and no diagnostic command, among other delivered features. Later implementation-status sections and dedicated guides contradict these current-state claims.

## Impact

Readers may avoid supported integration paths or unnecessarily build workarounds. The independent tests use the higher-ranked migration guides as the behavioral authority; this is not being reported as a missing product feature.

## Open questions

- Should the overview be updated to the current release, or retained with an explicit historical baseline date?
- Which document should own the concise current-state limitations list to avoid future drift?
