export type Scalar = string | number | boolean | null;
export type JsonValue = Scalar | JsonValue[] | { [key: string]: JsonValue };
export type OptionalScalar = Scalar | undefined;
export type OptionalJsonValue = JsonValue | undefined;
export type ConfigValue =
  OptionalScalar | ConfigValue[] | { [key: string]: ConfigValue };
export type UnknownRecord = Record<string, unknown>;
export type JsonRecord = { [key: string]: OptionalJsonValue };
