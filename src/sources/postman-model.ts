import type { JsonValue, UnknownRecord } from '../core/json.js';
import type {
  Evidence,
  ParameterContract,
} from '../contracts/documentation-contract.js';

export interface PostmanRequestEvidence {
  name?: string;
  folderPath?: string[];
  method?: string;
  rawUrl?: string;
  path?: string;
  operationIdentity?: string;
  parameters?: ParameterContract[];
  headers?: UnknownRecord[];
  body?: JsonValue;
  evidence?: Evidence;
  [key: string]: unknown;
}

export interface PostmanCollectionEvidence {
  name?: string;
  requests: PostmanRequestEvidence[];
  credentialLiterals?: string[];
  source?: {
    locator: string;
    revision: { kind: 'sha256'; value: string };
  };
}
