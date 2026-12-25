/**
 * Target-neutral model of the validation rules an OpenAPI document states.
 *
 * The parser's `ParsedSpec` is built for TypeScript text and drops most constraints, so this
 * model is built from the raw document instead. A schema target (see `ports/schema-target.ts`)
 * turns it into source code for one validation runtime.
 */

export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type SchemaTypeName =
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "object"
  | "array"
  | "null";

/** A `pattern` that compiles and uses only syntax every supported runtime accepts. */
export interface SchemaPattern {
  /** Escaped so it can be written between the slashes of a regular expression literal. */
  source: string;
  flags: "" | "u";
}

/**
 * One schema, normalised across OpenAPI 3.0 and 3.1: `nullable`, `type: [..., "null"]` and
 * `anyOf: [X, null]` all become `nullable`, and a boolean `exclusiveMinimum` becomes a number.
 */
export interface SchemaNode {
  /** Key into `SchemaModel.components`. Never combined with other keywords except `nullable`. */
  ref?: string;
  nullable?: true;
  types?: SchemaTypeName[];
  enum?: JsonValue[];
  const?: { value: JsonValue };
  minLength?: number;
  maxLength?: number;
  pattern?: SchemaPattern;
  format?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  multipleOf?: number;
  items?: SchemaNode | false;
  prefixItems?: SchemaNode[];
  minItems?: number;
  maxItems?: number;
  uniqueItems?: true;
  properties?: Array<{ name: string; schema: SchemaNode }>;
  required?: string[];
  additionalProperties?: SchemaNode | false;
  patternProperties?: Array<{ pattern: SchemaPattern; schema: SchemaNode }>;
  propertyNames?: SchemaNode;
  minProperties?: number;
  maxProperties?: number;
  allOf?: SchemaNode[];
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
  not?: SchemaNode;
  /** Property whose value selects the `anyOf`/`oneOf` branch, stated or found in the branches. */
  discriminator?: string;
}

export type SchemaExportKind = "component" | "body" | "query" | "path" | "response";

export interface SchemaExport {
  /** Identifier of the generated export. Unique within the model. */
  name: string;
  kind: SchemaExportKind;
  schema: SchemaNode;
  /** The TypeScript type fizzyx already emits for this value, or `unknown`. */
  tsType: string;
  /** One line for the doc comment: what the schema validates. */
  summary: string;
  /** JSON pointer of the schema in the source document. */
  pointer: string;
}

export interface SchemaOperation {
  /** Name of the generated request function. */
  functionName: string;
  method: string;
  path: string;
  body?: SchemaExport;
  query?: SchemaExport;
  pathParams?: SchemaExport;
  response?: SchemaExport;
}

export type SchemaDiagnosticCode =
  /** A validation keyword the model does not carry. The rule is not enforced. */
  | "unsupported-keyword"
  /** A `format` no generated check exists for. Carried as data, enforced only if registered. */
  | "unchecked-format"
  /** A `pattern` the regular expression engine rejects. The rule is not enforced. */
  | "invalid-pattern"
  /** A `pattern` using syntax one of the supported runtimes rejects. The rule is not enforced. */
  | "non-portable-pattern"
  /** A `$ref` that does not resolve inside the document. The value is not validated. */
  | "unresolved-ref"
  /** A request part that is described in a way the request function does not take. */
  | "skipped";

export interface SchemaDiagnostic {
  code: SchemaDiagnosticCode;
  /** JSON pointer into the source document. */
  pointer: string;
  /** The keyword, format or pattern concerned. Diagnostics with the same subject group. */
  subject: string;
  message: string;
}

export interface SchemaModel {
  /** Component schemas reachable from an operation export, keyed by `SchemaNode.ref`. */
  components: Record<string, SchemaExport>;
  /** In the order of the generated request functions. */
  operations: SchemaOperation[];
  /** Type names the exports' `tsType` use, by the generated file that declares them. */
  typeImports: { types: string[]; api: string[] };
  diagnostics: SchemaDiagnostic[];
}

export interface SchemaModelOptions {
  /** Also model the success response of every operation. */
  responses: boolean;
  /** False when no types file is generated, so named types cannot be imported. */
  hasTypesFile: boolean;
  /** `format` values the target checks. Every other format is reported. */
  checkedFormats: ReadonlySet<string>;
  /** Identifiers the target declares itself, which no export may take. */
  reservedNames: ReadonlyArray<string>;
}

export interface SchemaTargetOptions {
  schemasName: string;
  apiImportPath: string;
  typesImportPath?: string;
}

/** A package the generated schema file imports. The consumer project installs it. */
export interface SchemaTargetPackage {
  name: string;
  range: string;
}
