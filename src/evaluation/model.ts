import type {
  JsonValue,
  OptionalJsonValue,
  UnknownRecord,
} from '../core/json.js';

export interface ShapeField {
  path: string;
  types: string[];
  observedIn?: number;
  totalExecutions?: number;
  examples?: JsonValue[];
  [key: string]: unknown;
}

export interface ResponseShape {
  completeness?: string;
  successfulJsonExecutions?: number;
  fields: ShapeField[];
  [key: string]: unknown;
}

export interface Finding {
  id: string;
  severity?: string;
  category: string;
  summary?: string;
  evidenceClass?: string;
  evidence: string[];
  details?: UnknownRecord;
}

export interface CompactFinding extends Finding {
  parameter?: string;
  probeValue?: JsonValue;
  requestAccepted?: boolean;
  behaviorRelativeToBaseline?: string;
  interpretation?: string;
}

export interface Decision extends UnknownRecord {
  id: string;
  status?: string;
  question?: string;
  parameter?: string;
  resolution?: (UnknownRecord & { publicValues?: JsonValue[] }) | null;
  evidence?: UnknownRecord | unknown[];
}

export interface EvidenceComparison {
  findings: Finding[];
  unknowns: Array<string | Decision>;
}

export interface ResponseVariantModel extends UnknownRecord {
  httpStatus?: number;
  schemaRef?: string;
  evidence?: string[];
  documentedStatuses?: unknown[];
  observedStatuses?: unknown[];
  observedSchema?: { fields?: unknown[] };
}

export interface StructuralComparison extends UnknownRecord {
  completed?: boolean;
  baseline?: string;
  sameStructure?: boolean;
  addedPaths?: string[];
  removedPaths?: string[];
  typeChanges?: UnknownRecord[];
  arrayLengthChanges?: UnknownRecord[];
  changedValuePaths?: Array<{
    path: string;
    baseline: OptionalJsonValue[];
    probe: OptionalJsonValue[];
  }>;
}

export interface ResponseComparison extends StructuralComparison {
  reason?: string;
}
