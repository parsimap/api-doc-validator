import { builtInClassifier } from '../acceptance.js';
import { evaluateApplicableAssertions } from '../assertions.js';
import {
  evaluateExecution,
  type AcceptanceClassifierFn,
} from '../contract-result.js';
import type { ResponseEvaluator } from '../http.js';
import { maskedValueTypes } from '../observe.js';
import { collectRedactionPolicy, redactDeep } from '../redact.js';
import { responseRedactionPolicy } from '../sensitive-literals.js';
import type {
  DocumentationContract,
  ResolvedValidatorConfig,
  ValidationResult,
} from '../types.js';

/**
 * Judges each response before redaction, so masking a field such as `auth` cannot change a verdict.
 * What the result quotes from the response is redacted here, where the original is still available to
 * say which values are sensitive. A plugin classifier still receives the redacted response.
 */
export function createResponseEvaluator(
  contract: DocumentationContract,
  config: ResolvedValidatorConfig,
  classify: AcceptanceClassifierFn,
): ResponseEvaluator {
  const plugin = !builtInClassifier(config.acceptance);
  return (original, redacted) => {
    const policy = responseRedactionPolicy(
      collectRedactionPolicy(config),
      original.json,
    );
    const quoted = <T>(value: T): T => redactDeep(value, policy, '', true);
    const execution = { ...redacted, response: original };
    const judged = evaluateExecution(
      contract,
      execution,
      plugin ? (subject) => classify(subject, redacted.response) : classify,
    );
    const { acceptance, basicContract } = judged;
    const validation: ValidationResult = {
      ...judged,
      reason: quoted(judged.reason),
      execution: {
        ...judged.execution,
        contentType: redacted.response.contentType,
        reason: quoted(judged.execution?.reason),
      },
      acceptance: {
        ...acceptance,
        reason: quoted(acceptance?.reason),
        evidence: quoted(acceptance?.evidence),
      },
      basicContract: quoted(basicContract),
    };
    const semantic = evaluateApplicableAssertions(
      contract.semanticAssertions ?? [],
      { ...execution, validation },
    );
    return {
      validation,
      semanticValidation: {
        ...semantic,
        assertions: semantic.assertions.map((assertion) =>
          'observedValues' in assertion
            ? {
                ...assertion,
                observedValues: quoted(assertion.observedValues),
              }
            : assertion,
        ),
      },
      responseObservations: {
        maskedTypes: maskedValueTypes(original.json, redacted.response.json),
      },
    };
  };
}
