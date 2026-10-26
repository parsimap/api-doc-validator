# Mutation pilot

The scheduled mutation pilot targets compiled redaction and runtime-redirect code through Stryker's command runner. The adapter is necessary because Stryker 10's TypeScript preprocessing currently calls a compiler API that TypeScript 7 removed. `npm run test:mutation` always rebuilds before mutating, Stryker restores the compiled files afterward, and authored TypeScript is never mutated in place.

The pilot mutates the complete compiled redaction and HTTP modules, rather than generated line ranges that can drift as source changes. Its command suite covers redaction, redirects, retries, and host pacing, including `shouldRetry` and per-hop admission. The 85% gate applies to that complete scope.

Only arithmetic, arrow-function, assignment, optional-chaining, and update-operator mutations remain excluded. Those operators primarily exercise compiled control-flow syntax and counters outside the selected security decisions. Block, call, string, array, object, and method mutations remain enabled so skipped safety work, weakened messages/credentials, and altered request construction are observable.

All reported survivors are reviewed after each scheduled run. The current categories are:

- equivalent regex variants whose behavior is already covered by the overlapping sensitive-key matcher;
- defensive type and null guards that are exercised directly by nested array/object, malformed JSON, JSON primitive, empty-secret, configured-header, plugin-secret, and runtime-secret tests;
- redundant URL-key checks followed by the shared credential-assignment redactor;
- assigning an `undefined` dispatcher property, which is behaviorally equivalent to omitting it for the built-in fetch implementation and is outside redirect admission.

Security-boundary behavior has dedicated tests independent of the aggregate score: foreign redirect servers must receive zero requests, 301/302/303/307/308 method and body rules are asserted, every credential source is collected, all sensitive header and URL forms are redacted, and explicit empty-secret handling cannot suppress later secrets. Any future survivor that weakens those outcomes must receive a focused regression test before the scheduled gate can be considered healthy.
