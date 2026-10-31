# Mutation pilot

The scheduled mutation pilot targets compiled redaction and runtime-redirect code through Stryker's command runner. The adapter is necessary because Stryker 10's TypeScript preprocessing currently calls a compiler API that TypeScript 7 removed. `npm run test:mutation` always rebuilds before mutating, Stryker restores the compiled files afterward, and authored TypeScript is never mutated in place.

Mutation testing runs in three scopes, each with its own config and job in `.github/workflows/mutation.yml`: this pilot (redaction and HTTP, `stryker.config.mjs`), response evaluation (`stryker.evaluation.config.mjs`), and reconciliation (`stryker.reconciliation.config.mjs`). Each runs one worker per CPU, each worker runs its test files one at a time, and only `dist/` is modified. The pilot mutates the complete compiled redaction and HTTP modules, rather than generated line ranges that can drift as source changes. Its command suite is every test file that exercises those modules directly: redaction (`redact`, `redaction-properties`, `redaction-boundaries`, `request-builders-auth`), redirects, retries, host pacing, response-size limits (`resource-boundaries`), request materialization (`request-parser`), and HTTP execution boundaries (`http-boundaries`). The 85% gate applies to that complete scope. A test that covers either module belongs in the command suite; otherwise its kills are invisible to the gate.

Baseline history: the original four-file suite scored 67.08% (159 survivors, including the response-byte cap, the whole materialization function, and short-credential collection). Adding the existing resource-boundary, materialization, and authentication tests raised it to 76.74%. Focused HTTP and redaction boundary tests then raised HTTP to 98.2% and redaction to at least 98.2%.

Only arithmetic, arrow-function, assignment, optional-chaining, and update-operator mutations remain excluded. Those operators primarily exercise compiled control-flow syntax and counters outside the selected security decisions. Block, call, string, array, object, and method mutations remain enabled so skipped safety work, weakened messages/credentials, and altered request construction are observable.

All reported survivors are reviewed after each scheduled run. A survivor is either killed by a focused test or, when no input can distinguish it, marked in the source with `// Stryker disable next-line <mutators>: <reason>`. The reason must state why the mutant is equivalent; it is reviewed like code. Current equivalent categories:

- regex variants already covered by the overlapping sensitive-key matcher, and anchors on patterns whose match is already forced to span the value;
- defaults and fallbacks that callers never reach (an upper-cased method is always passed; `executionSafety` always gives a reason; the final redirect hop always returns or throws);
- redundant checks followed by an equivalent one (the second response-budget guard, the per-key URL redaction followed by the shared credential-assignment redactor, the retry break before the loop bound, the pacing guard whose `NaN` delay also skips the sleep);
- cache-only changes to the compiled secret matcher;
- assigning an `undefined` dispatcher property, which is behaviorally equivalent to omitting it for the built-in fetch implementation and is outside redirect admission.

A disable comment covers only the next compiled line, so a few equivalent mutants whose code compiles onto a following line still appear as survivors.

Security-boundary behavior has dedicated tests independent of the aggregate score: foreign redirect servers must receive zero requests, 301/302/303/307/308 method and body rules are asserted, every credential source is collected, all sensitive header and URL forms are redacted, and explicit empty-secret handling cannot suppress later secrets. Any future survivor that weakens those outcomes must receive a focused regression test before the scheduled gate can be considered healthy.
