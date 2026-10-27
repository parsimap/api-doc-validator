# Mutation survivor review

Target 49d1cb8ed3e21662d16453fc473cdf525b99e41c; 159 survivors reviewed. The score remains 67.08%, below the required 85%.

This is a review of mutant effects and command coverage, not a claim that the unmutated product contains 159 bugs. No survivor was silently excluded to raise the score. Independent acceptance checks cover several missing boundaries but do not repair the scheduled pilot.

## http-diagnostics
Mutants (3): 2, 110, 112.
Error names/messages change; not evidence that redirect admission itself can be bypassed. Diagnostic assertions do not cover these strings.

## http-redirect-headers
Mutants (4): 3, 8, 10, 15.
Header removal/method rewrite variants are not all equivalent. Missing content-length/transfer-encoding and retained-header combinations need focused method/header controls in the pilot command.

## http-method-default
Mutants (1): 50.
Fallback method literal is not exercised when typed materialized requests always supply a method; equivalence is limited to that precondition.

## http-dispatcher
Mutants (1): 73.
Explicit undefined dispatcher is equivalent to omission for the built-in fetch path, as the pilot documentation notes; custom dependency interaction is not claimed equivalent.

## http-initial-pacing
Mutants (1): 121.
Undefined first-start timestamp computes NaN instead of zero; both skip sleeping and then store the actual clock. Plausible equivalent for finite numeric clocks and this branch.

## http-zero-delay
Mutants (1): 126.
Always invoking sleep also calls sleep(0); scheduling/interaction differs, while this mutation does not remove a positive pacing delay.

## http-response-budget
Mutants (34): 132, 133, 134, 135, 136, 137, 138, 139, 140, 141, 143, 146, 147, 148, 149, 150, 151, 152, 153, 154, 155, 156, 159, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169, 171.
Response-reader and byte-budget branches are largely outside the selected command tests. Some boundary operators may be equivalent, but whole-read bypass and removal of chunk slicing are substantive budget weakenings; do not dismiss the group as equivalent.

## http-header-capture
Mutants (7): 172, 173, 180, 182, 184, 185, 186.
Selected response-header capture can be removed/altered without detection in this command scope. This is an evidence fidelity coverage gap, not proof of a current live leak.

## http-retry-methods
Mutants (6): 190, 191, 192, 193, 194, 209.
Retry eligibility for HEAD/PUT/DELETE/OPTIONS/TRACE and the numeric status guard lacks full selected-command coverage. Guard equivalence is conditional on validated response types.

## http-execution
Mutants (8): 228, 243, 245, 255, 265, 266, 272, 276.
Content-type evidence, network-error state, timeout cleanup and archived request materialization contain surviving changes. Some final-attempt guards may be redundant, but timer cleanup and evidence omission are meaningful untested effects.

## http-materialization
Mutants (52): 279, 280, 281, 282, 284, 285, 286, 287, 288, 289, 290, 291, 292, 293, 294, 295, 297, 298, 299, 300, 301, 302, 304, 305, 306, 307, 308, 309, 310, 311, 312, 313, 314, 315, 316, 317, 318, 319, 320, 321, 322, 323, 324, 325, 326, 327, 328, 329, 330, 331, 332, 333.
The entire request builder, API rebasing, configured authentication replacement and request metadata can change without these four command test files detecting it. Whole-function survivor 279 proves this is substantive missing pilot coverage.

## redact-name-matchers
Mutants (6): 338, 339, 340, 341, 342, 343.
Secondary key matchers overlap shared redaction for some names, but broader/narrower regex variants are not proved equivalent for all keys. Treat as conditional redundancy or untested input forms.

## redact-name-normalization
Mutants (3): 372, 373, 374.
Default names, plus handling and percent decoding change. Encoded-key raw strings need specific controls; removal of decoding is not universally equivalent.

## redact-secret-collection
Mutants (14): 390, 399, 406, 407, 417, 419, 420, 425, 426, 429, 438, 441, 445, 448.
Credential type/name guards, minimum length, short plugin/runtime values, overlapping-secret order and added default secrets are not uniformly equivalent. In particular mutant 438 weakens the documented any-length credential boundary; 448 can change overlapping-secret replacement.

## redact-string-defaults
Mutants (2): 452, 455.
Default secret-array and null-string fallback variants alter exceptional/default-input behavior; no general equivalence claim.

## redact-header-defaults
Mutants (1): 463.
Default secret-array variation is not observed for the selected normal inputs; not a proven universal equivalence.

## redact-url
Mutants (6): 468, 471, 473, 474, 476, 477.
Shared assignment redaction can make the URL parameter loop redundant for many inputs, but encoded names, fallback invalid URLs and placeholder choice need separate proof. Do not count all such survivors as harmless.

## redact-deep-defaults
Mutants (2): 478, 479.
Added default secrets/parent key change the default invocation contract and may over-redact unrelated values; not a current-product defect count.

## redact-json-whitespace
Mutants (1): 492.
Removing trim changes parsing of leading-whitespace serialized JSON, especially escaped sensitive keys. Selected controls do not establish equivalence.

## redact-json-prefix
Mutants (3): 493, 497, 499.
Forcing JSON parse attempts for more strings generally preserves output through guarded parsing/catch but changes cost and invocation behavior; no score exclusion is applied.

## redact-json-object-guard
Mutants (3): 502, 504, 505.
Under the existing successful JSON parse of a string beginning with object/array syntax, the value is already a non-null object. The guard variants are plausibly equivalent under that prefix precondition.

## Receipts

Full report: ignored reports/mutation/mutation.json. Detailed per-mutant review: ignored e2e-independent/.runs/mutation-survivor-review.json.
The pilot restored authored source files. Its in-place preprocessing temporarily added type-check suppression comments and restored earlier copies of existing harness files; those harness checks were reapplied and tested before the final acceptance rerun. No authored product fix was made.
