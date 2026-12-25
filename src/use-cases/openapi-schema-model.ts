import { toFnName, toPascalCase } from "../domain/codegen-utils";
import type { ParsedEndpoint, ParsedSpec } from "../domain/openapi-models";
import type {
  JsonValue,
  SchemaDiagnostic,
  SchemaDiagnosticCode,
  SchemaExport,
  SchemaExportKind,
  SchemaModel,
  SchemaModelOptions,
  SchemaNode,
  SchemaOperation,
  SchemaPattern,
  SchemaTypeName,
} from "../domain/openapi-schema-models";
import { buildSchemaNameResolver, extractRawSchemas, maybeUnwrapEnvelope } from "./openapi-parser";

type Raw = Record<string, unknown>;

const isRecord = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const TYPE_NAMES = new Set<string>([
  "string",
  "number",
  "integer",
  "boolean",
  "object",
  "array",
  "null",
]);

/** Keywords that describe a value without restricting it. Left out without a report. */
const ANNOTATIONS = new Set([
  "title",
  "description",
  "default",
  "example",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
  "externalDocs",
  "xml",
  "$comment",
  "$id",
  "$schema",
  "$anchor",
  "$defs",
  "definitions",
  "contentMediaType",
  "contentEncoding",
  "contentSchema",
]);

/** Keywords `convert` reads. Anything else that is not an annotation is reported. */
const HANDLED = new Set([
  "$ref",
  "type",
  "nullable",
  "enum",
  "const",
  "minLength",
  "maxLength",
  "pattern",
  "format",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "items",
  "prefixItems",
  "minItems",
  "maxItems",
  "uniqueItems",
  "properties",
  "required",
  "additionalProperties",
  "patternProperties",
  "propertyNames",
  "minProperties",
  "maxProperties",
  "allOf",
  "anyOf",
  "oneOf",
  "not",
  "discriminator",
]);

/**
 * Formats that say how a number or a file is encoded, not what a string may contain.
 * `int32` is turned into its bounds; the others restrict nothing JavaScript can check.
 */
const ENCODING_FORMATS = new Set(["int32", "int64", "float", "double", "binary", "password"]);

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

const escapePointer = (segment: string): string => segment.replace(/~/g, "~0").replace(/\//g, "~1");

const child = (pointer: string, ...segments: Array<string | number>): string =>
  `${pointer}/${segments.map((segment) => escapePointer(String(segment))).join("/")}`;

/**
 * Checks a `pattern` against the syntax shared by Hermes, the mini program runtimes
 * (JavaScriptCore on iOS, V8 on Android) and browsers, and prepares it for a literal.
 *
 * Compiling here only proves the pattern is valid for the engine running the generator, which
 * accepts more than the oldest supported runtime does, so newer syntax is found by reading
 * the pattern: lookbehind needs iOS 16.4, inline modifiers need iOS 26 and are not in Hermes.
 *
 * The `u` flag is used only for patterns that need it (`\p{…}`, `\u{…}`). Without it a
 * pattern means what `new RegExp(pattern)` means on a JavaScript server.
 */
export function compilePattern(
  pattern: string,
):
  | { ok: true; pattern: SchemaPattern }
  | { ok: false; code: SchemaDiagnosticCode; reason: string } {
  let needsUnicode = false;
  let inClass = false;
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "\\") {
      const next = pattern[index + 1];
      if ((next === "p" || next === "P" || next === "u") && pattern[index + 2] === "{") {
        needsUnicode = true;
      }
      index += 1;
    } else if (inClass) {
      if (char === "]") inClass = false;
    } else if (char === "[") {
      inClass = true;
    } else if (char === "(" && pattern[index + 1] === "?") {
      const rest = pattern.slice(index + 2);
      if (rest.startsWith("<=") || rest.startsWith("<!")) {
        return {
          ok: false,
          code: "non-portable-pattern",
          reason: "lookbehind is rejected by JavaScriptCore before iOS 16.4",
        };
      }
      if (/^[a-z]*(?:-[a-z]+)?:/.test(rest) && !rest.startsWith(":")) {
        return {
          ok: false,
          code: "non-portable-pattern",
          reason: "inline modifiers are rejected by Hermes and by JavaScriptCore before iOS 26",
        };
      }
    }
  }
  const flags = needsUnicode ? "u" : "";
  try {
    return { ok: true, pattern: { source: new RegExp(pattern, flags).source, flags } };
  } catch (cause) {
    return {
      ok: false,
      code: "invalid-pattern",
      reason: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

const lowerFirst = (value: string): string => value.charAt(0).toLowerCase() + value.slice(1);

const toIdentifier = (value: string): string => {
  const cleaned = value.replace(/[^A-Za-z0-9_$]/g, "_");
  return /^[A-Za-z_$]/.test(cleaned) ? cleaned : `_${cleaned}`;
};

const containsTypeName = (typeText: string, name: string): boolean => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^A-Za-z0-9_$])${escaped}($|[^A-Za-z0-9_$])`).test(typeText);
};

/** A schema that accepts everything states no rule, so it is left out. */
const meaningful = (node: SchemaNode): SchemaNode | undefined =>
  Object.keys(node).length > 0 ? node : undefined;

const isNullOnly = (node: SchemaNode): boolean =>
  Object.keys(node).length === 1 && node.types?.length === 1 && node.types[0] === "null";

const isPrimitive = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/** The values a schema limits a property to, when it lists them. */
const pinnedValues = (schema: unknown): (string | number | boolean)[] | undefined => {
  if (!isRecord(schema)) return undefined;
  if (isPrimitive(schema.const)) return [schema.const];
  if (Array.isArray(schema.enum) && schema.enum.length > 0 && schema.enum.every(isPrimitive)) {
    return schema.enum;
  }
  return undefined;
};

/**
 * Builds the validation model for the request side of every operation, and for the success
 * responses when asked. Names follow the generated client: an operation's exports are the
 * request function's name plus `Body`, `QueryParams`, `PathParams` or `Response`.
 */
export function buildSchemaModel(
  doc: Raw,
  spec: ParsedSpec,
  options: SchemaModelOptions,
): SchemaModel {
  const diagnostics: SchemaDiagnostic[] = [];
  const components: Record<string, SchemaExport> = {};
  const rawSchemas = extractRawSchemas(doc);
  const resolveSchemaName = buildSchemaNameResolver(rawSchemas);
  const typeNames = Object.keys(spec.types);
  const usedNames = new Set(options.reservedNames);

  const report = (
    code: SchemaDiagnosticCode,
    pointer: string,
    subject: string,
    message: string,
  ): void => {
    diagnostics.push({ code, pointer, subject, message });
  };

  const uniqueName = (wanted: string): string => {
    let name = wanted;
    for (let counter = 2; usedNames.has(name); counter += 1) name = `${wanted}${counter}`;
    usedNames.add(name);
    return name;
  };

  /** Named types can only be used when a types file is generated to import them from. */
  const usableType = (typeText: string | undefined): string => {
    if (!typeText) return "unknown";
    if (options.hasTypesFile) return typeText;
    return typeNames.some((name) => containsTypeName(typeText, name)) ? "unknown" : typeText;
  };

  const resolvePointer = (ref: string): { value: unknown; pointer: string } | undefined => {
    if (!ref.startsWith("#")) return undefined;
    let value: unknown = doc;
    const segments = ref
      .slice(1)
      .split("/")
      .slice(1)
      .map((segment) => {
        let decoded = segment;
        try {
          decoded = decodeURIComponent(segment);
        } catch {
          // Not percent-encoded; use the segment as written.
        }
        return decoded.replace(/~1/g, "/").replace(/~0/g, "~");
      });
    for (const segment of segments) {
      if (Array.isArray(value)) value = value[Number(segment)];
      else if (isRecord(value)) value = value[segment];
      else return undefined;
    }
    return value === undefined
      ? undefined
      : { value, pointer: `#${segments.map((segment) => `/${escapePointer(segment)}`).join("")}` };
  };

  /** Follows `$ref` on a non-schema object: a parameter, request body or response. */
  const resolveObject = (value: unknown, pointer: string): { value: Raw; pointer: string } => {
    let current: { value: unknown; pointer: string } = { value, pointer };
    const seen = new Set<unknown>();
    while (isRecord(current.value) && typeof current.value.$ref === "string") {
      if (seen.has(current.value)) break;
      seen.add(current.value);
      const target = resolvePointer(current.value.$ref);
      if (!target) {
        report(
          "unresolved-ref",
          current.pointer,
          current.value.$ref,
          `$ref ${current.value.$ref} does not resolve inside the document`,
        );
        return { value: {}, pointer: current.pointer };
      }
      current = target;
    }
    return { value: isRecord(current.value) ? current.value : {}, pointer: current.pointer };
  };

  /** A schema with every `$ref` at its root followed, for reading its shape. */
  const derefSchema = (schema: unknown): Raw | undefined => {
    let current = schema;
    const seen = new Set<unknown>();
    while (isRecord(current) && typeof current.$ref === "string" && !seen.has(current)) {
      seen.add(current);
      current = resolvePointer(current.$ref)?.value;
    }
    return isRecord(current) ? current : undefined;
  };

  /** The component a `$ref` names, when it points at `#/components/schemas/<name>` itself. */
  const componentKeyOf = (ref: string): string | undefined => {
    const prefix = "#/components/schemas/";
    const target = ref.startsWith(prefix) ? resolvePointer(ref) : undefined;
    if (!target) return undefined;
    const rest = target.pointer.slice(prefix.length);
    if (rest.includes("/")) return undefined;
    const key = rest.replace(/~1/g, "/").replace(/~0/g, "~");
    return Object.prototype.hasOwnProperty.call(rawSchemas, key) ? key : undefined;
  };

  const ensureComponent = (key: string): void => {
    if (components[key]) return;
    const typeName = resolveSchemaName(key);
    const raw = rawSchemas[key];
    const pointer = child("#/components/schemas", key);
    // The parser names an array of objects after its item type, so the array is `Name[]`.
    const items =
      isRecord(raw) && raw.type === "array" && !raw.enum ? derefSchema(raw.items) : undefined;
    const isItemNamed =
      items !== undefined && items.type === "object" && isRecord(items.properties);
    const entry: SchemaExport = {
      name: uniqueName(`${lowerFirst(toIdentifier(typeName))}Schema`),
      kind: "component",
      schema: {},
      tsType: usableType(isItemNamed ? `${typeName}[]` : typeName),
      summary: `Component schema \`${key}\`.`,
      pointer,
    };
    // Registered before its body is converted, so a cycle finds it.
    components[key] = entry;
    entry.schema = convert(raw, pointer, new Set());
  };

  const numberKeyword = (schema: Raw, keyword: string, pointer: string): number | undefined => {
    const value = schema[keyword];
    if (value === undefined) return undefined;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    report(
      "unsupported-keyword",
      child(pointer, keyword),
      keyword,
      `${keyword} is not a number, so it is not enforced`,
    );
    return undefined;
  };

  const usePattern = (pattern: string, pointer: string): SchemaPattern | undefined => {
    const compiled = compilePattern(pattern);
    if (compiled.ok) return compiled.pattern;
    report(
      compiled.code,
      pointer,
      pattern,
      `pattern ${JSON.stringify(pattern)} is not enforced: ${compiled.reason}`,
    );
    return undefined;
  };

  const convertList = (value: unknown, pointer: string, inline: Set<unknown>): SchemaNode[] =>
    Array.isArray(value)
      ? value.map((item, index) => convert(item, child(pointer, index), inline))
      : [];

  /** Finds the property that tells the branches of a union apart: each lists its own values. */
  const findDiscriminator = (branches: unknown[]): string | undefined => {
    const shapes = branches.map((branch) => derefSchema(branch));
    const first = shapes[0];
    if (shapes.length < 2 || !first || !isRecord(first.properties)) return undefined;
    for (const name of Object.keys(first.properties)) {
      const values = shapes.map((shape) => {
        const required = shape && Array.isArray(shape.required) && shape.required.includes(name);
        return required && isRecord(shape.properties)
          ? pinnedValues(shape.properties[name])
          : undefined;
      });
      // Branches that list separate values for the property cannot both be meant.
      const all = values.flatMap((list) => list ?? []).map((value) => JSON.stringify(value));
      if (values.every((list) => list !== undefined) && new Set(all).size === all.length) {
        return name;
      }
    }
    return undefined;
  };

  const convertUnion = (
    schema: Raw,
    keyword: "anyOf" | "oneOf",
    pointer: string,
    inline: Set<unknown>,
    node: SchemaNode,
  ): void => {
    const rawBranches = schema[keyword] as unknown[];
    let branches = convertList(rawBranches, child(pointer, keyword), inline);
    let kept = rawBranches;
    const onlyKeyword = Object.keys(node).length === 0;
    if (onlyKeyword && branches.some(isNullOnly) && !branches.every(isNullOnly)) {
      kept = rawBranches.filter((_, index) => !isNullOnly(branches[index]!));
      branches = branches.filter((branch) => !isNullOnly(branch));
      node.nullable = true;
      if (branches.length === 1) {
        Object.assign(node, branches[0]);
        return;
      }
    }
    // `anyOf` of single-type value lists is one value list; the issue then names every value.
    const listed = branches.map((branch) =>
      Object.keys(branch).every((key) => key === "types" || key === "enum" || key === "const")
        ? (branch.enum ?? (branch.const ? [branch.const.value] : undefined))
        : undefined,
    );
    const kinds = new Set(branches.map((branch) => JSON.stringify(branch.types ?? null)));
    if (keyword === "anyOf" && kinds.size === 1 && listed.every((values) => values !== undefined)) {
      const types = branches[0]?.types;
      const merged: SchemaNode = {
        ...(types ? { types } : {}),
        enum: listed.flat() as JsonValue[],
      };
      if (onlyKeyword) Object.assign(node, merged);
      else node.allOf = [...(node.allOf ?? []), merged];
      return;
    }
    const stated = isRecord(schema.discriminator) ? schema.discriminator.propertyName : undefined;
    if (typeof stated === "string") {
      // A stated discriminator selects by mapping or schema name, which the branch schemas
      // need not repeat. Pin the property in each branch so plain keywords carry the rule.
      const mapping =
        isRecord(schema.discriminator) && isRecord(schema.discriminator.mapping)
          ? schema.discriminator.mapping
          : {};
      branches = branches.map((branch, index) => {
        const raw = kept[index];
        const shape = derefSchema(raw);
        const listed =
          shape && isRecord(shape.properties) ? pinnedValues(shape.properties[stated]) : undefined;
        const ref = isRecord(raw) && typeof raw.$ref === "string" ? raw.$ref : undefined;
        if (listed?.length === 1 || !ref) return branch;
        const mapped = Object.entries(mapping)
          .filter(([, target]) => target === ref || target === ref.split("/").pop())
          .map(([value]) => value);
        // Without a mapping entry the value is the schema's name, unless the branch says otherwise.
        if (mapped.length === 0 && listed) return branch;
        const values = mapped.length > 0 ? mapped : [ref.split("/").pop() ?? ""];
        return {
          allOf: [
            branch,
            { properties: [{ name: stated, schema: { enum: values } }], required: [stated] },
          ],
        };
      });
      node.discriminator = stated;
    } else {
      const found = findDiscriminator(kept);
      if (found !== undefined) node.discriminator = found;
    }
    node[keyword] = branches;
  };

  function convert(schema: unknown, pointer: string, inline: Set<unknown>): SchemaNode {
    if (schema === true || schema === undefined) return {};
    if (schema === false) return { not: {} };
    if (!isRecord(schema)) {
      report(
        "unsupported-keyword",
        pointer,
        "schema",
        "schema is not an object, so it accepts any value",
      );
      return {};
    }

    if (typeof schema.$ref === "string") {
      const ref = schema.$ref;
      let target: SchemaNode;
      const key = componentKeyOf(ref);
      const resolved = key === undefined ? resolvePointer(ref) : undefined;
      if (key !== undefined) {
        ensureComponent(key);
        target = { ref: key };
      } else if (resolved && !inline.has(resolved.value)) {
        target = convert(resolved.value, resolved.pointer, new Set(inline).add(resolved.value));
      } else {
        report(
          "unresolved-ref",
          pointer,
          ref,
          resolved
            ? `$ref ${ref} is recursive outside components/schemas, so the value is not validated`
            : `$ref ${ref} does not resolve inside the document, so the value is not validated`,
        );
        target = {};
      }
      const { $ref: _ref, ...siblings } = schema;
      void _ref;
      const rules = Object.keys(siblings).filter((keyword) => HANDLED.has(keyword));
      if (rules.length === 0) return target;
      // Not valid OpenAPI 3.0, but common, and the generated type reads it as `| null` too.
      if (rules.length === 1 && siblings.nullable === true) return { ...target, nullable: true };
      // OpenAPI 3.1 lets keywords sit beside `$ref`; both must hold.
      return { allOf: [target, convert(siblings, pointer, inline)] };
    }

    const node: SchemaNode = {};
    for (const keyword of Object.keys(schema)) {
      if (HANDLED.has(keyword) || ANNOTATIONS.has(keyword) || keyword.startsWith("x-")) continue;
      report(
        "unsupported-keyword",
        child(pointer, keyword),
        keyword,
        `${keyword} is not supported, so it is not enforced`,
      );
    }

    const declared = (Array.isArray(schema.type) ? schema.type : [schema.type]).filter(
      (type): type is SchemaTypeName => typeof type === "string" && TYPE_NAMES.has(type),
    );
    if (schema.type !== undefined && declared.length === 0) {
      report(
        "unsupported-keyword",
        child(pointer, "type"),
        "type",
        "type names no known type, so it is not enforced",
      );
    }
    const types = [...new Set(declared)];
    const withoutNull = types.filter((type) => type !== "null");
    if (schema.nullable === true || (types.includes("null") && withoutNull.length > 0)) {
      node.nullable = true;
    }
    if (withoutNull.length > 0) node.types = withoutNull;
    else if (types.length > 0) node.types = types;

    if (Array.isArray(schema.enum)) node.enum = schema.enum as JsonValue[];
    if ("const" in schema) node.const = { value: schema.const as JsonValue };

    node.minLength = numberKeyword(schema, "minLength", pointer);
    node.maxLength = numberKeyword(schema, "maxLength", pointer);
    if (typeof schema.pattern === "string") {
      node.pattern = usePattern(schema.pattern, child(pointer, "pattern"));
    }
    if (typeof schema.format === "string") {
      if (schema.format === "int32") {
        node.minimum = INT32_MIN;
        node.maximum = INT32_MAX;
      } else if (!ENCODING_FORMATS.has(schema.format)) {
        node.format = schema.format;
        if (!options.checkedFormats.has(schema.format)) {
          report(
            "unchecked-format",
            child(pointer, "format"),
            schema.format,
            `format ${JSON.stringify(schema.format)} has no generated check; it is enforced only after the application registers one`,
          );
        }
      }
    }

    const minimum = numberKeyword(schema, "minimum", pointer);
    const maximum = numberKeyword(schema, "maximum", pointer);
    if (minimum !== undefined) node.minimum = Math.max(minimum, node.minimum ?? minimum);
    if (maximum !== undefined) node.maximum = Math.min(maximum, node.maximum ?? maximum);
    // OpenAPI 3.0 writes an exclusive bound as a boolean that changes `minimum`/`maximum`.
    if (schema.exclusiveMinimum === true && minimum !== undefined) {
      node.exclusiveMinimum = minimum;
      delete node.minimum;
    } else if (typeof schema.exclusiveMinimum !== "boolean") {
      node.exclusiveMinimum = numberKeyword(schema, "exclusiveMinimum", pointer);
    }
    if (schema.exclusiveMaximum === true && maximum !== undefined) {
      node.exclusiveMaximum = maximum;
      delete node.maximum;
    } else if (typeof schema.exclusiveMaximum !== "boolean") {
      node.exclusiveMaximum = numberKeyword(schema, "exclusiveMaximum", pointer);
    }
    node.multipleOf = numberKeyword(schema, "multipleOf", pointer);

    if (schema.items === false) node.items = false;
    else if (isRecord(schema.items))
      node.items = meaningful(convert(schema.items, child(pointer, "items"), inline));
    if (Array.isArray(schema.prefixItems)) {
      node.prefixItems = convertList(schema.prefixItems, child(pointer, "prefixItems"), inline);
    }
    node.minItems = numberKeyword(schema, "minItems", pointer);
    node.maxItems = numberKeyword(schema, "maxItems", pointer);
    if (schema.uniqueItems === true) node.uniqueItems = true;

    if (isRecord(schema.properties)) {
      node.properties = Object.entries(schema.properties).map(([name, property]) => ({
        name,
        schema: convert(property, child(pointer, "properties", name), inline),
      }));
    }
    if (Array.isArray(schema.required)) {
      const required = [...new Set(schema.required.filter((name) => typeof name === "string"))];
      if (required.length > 0) node.required = required;
    }
    if (schema.additionalProperties === false) node.additionalProperties = false;
    else if (isRecord(schema.additionalProperties)) {
      node.additionalProperties = meaningful(
        convert(schema.additionalProperties, child(pointer, "additionalProperties"), inline),
      );
    }
    if (isRecord(schema.patternProperties)) {
      const entries: NonNullable<SchemaNode["patternProperties"]> = [];
      for (const [source, property] of Object.entries(schema.patternProperties)) {
        const propertyPointer = child(pointer, "patternProperties", source);
        const pattern = usePattern(source, propertyPointer);
        if (pattern) entries.push({ pattern, schema: convert(property, propertyPointer, inline) });
        // Keys this pattern would have claimed must not fall through to a stricter rule.
        else delete node.additionalProperties;
      }
      if (entries.length > 0) node.patternProperties = entries;
    }
    if (schema.propertyNames !== undefined) {
      node.propertyNames = convert(schema.propertyNames, child(pointer, "propertyNames"), inline);
    }
    node.minProperties = numberKeyword(schema, "minProperties", pointer);
    node.maxProperties = numberKeyword(schema, "maxProperties", pointer);

    if (schema.not !== undefined) node.not = convert(schema.not, child(pointer, "not"), inline);
    if (Array.isArray(schema.allOf)) {
      node.allOf = convertList(schema.allOf, child(pointer, "allOf"), inline);
    }

    for (const keyword of Object.keys(node) as Array<keyof SchemaNode>) {
      if (node[keyword] === undefined) delete node[keyword];
    }

    // A lone `allOf: [X]` is a wrapper some generators put around a `$ref`.
    if (node.allOf?.length === 1 && Object.keys(node).length === 1) {
      const only = node.allOf[0]!;
      delete node.allOf;
      Object.assign(node, only);
    }

    for (const keyword of ["anyOf", "oneOf"] as const) {
      if (Array.isArray(schema[keyword]) && (schema[keyword] as unknown[]).length > 0) {
        convertUnion(schema, keyword, pointer, inline, node);
      }
    }
    return node;
  }

  const parametersOf = (holder: Raw, pointer: string): Array<{ value: Raw; pointer: string }> =>
    Array.isArray(holder.parameters)
      ? holder.parameters.map((parameter, index) =>
          resolveObject(parameter, child(pointer, "parameters", index)),
        )
      : [];

  const makeExport = (
    wanted: string,
    kind: SchemaExportKind,
    schema: SchemaNode,
    tsType: string,
    summary: string,
    pointer: string,
  ): SchemaExport => {
    const name = uniqueName(wanted);
    if (name !== wanted) {
      report(
        "skipped",
        pointer,
        wanted,
        `export ${wanted} is already taken, so this schema is exported as ${name}`,
      );
    }
    return { name, kind, schema, tsType, summary, pointer };
  };

  const buildOperation = (endpoint: ParsedEndpoint): SchemaOperation | undefined => {
    const paths = isRecord(doc.paths) ? doc.paths : {};
    const item = paths[endpoint.path];
    const operation = isRecord(item) ? item[endpoint.method] : undefined;
    if (!isRecord(item) || !isRecord(operation)) return undefined;
    const itemPointer = child("#/paths", endpoint.path);
    const pointer = child(itemPointer, endpoint.method);
    const functionName = toFnName(endpoint);
    const typePrefix = toPascalCase(functionName);
    const label = `${endpoint.method.toUpperCase()} ${endpoint.path}`;
    const result: SchemaOperation = { functionName, method: endpoint.method, path: endpoint.path };

    // Same precedence as the parser: the operation overrides the path item, and a path
    // parameter the operation leaves out is taken from a sibling operation.
    const declared = new Map<string, { value: Raw; pointer: string }>();
    for (const parameter of [
      ...parametersOf(item, itemPointer),
      ...parametersOf(operation, pointer),
    ]) {
      declared.set(`${String(parameter.value.in)}:${String(parameter.value.name)}`, parameter);
    }
    const sibling = (name: string): { value: Raw; pointer: string } | undefined => {
      let found: { value: Raw; pointer: string } | undefined;
      for (const method of ["get", "post", "put", "delete", "patch", "head", "options"]) {
        const other = item[method];
        if (!isRecord(other)) continue;
        for (const parameter of parametersOf(other, child(itemPointer, method))) {
          if (parameter.value.in === "path" && parameter.value.name === name) found = parameter;
        }
      }
      return found;
    };
    const parameterSchema = (location: "path" | "query", name: string): SchemaNode => {
      const parameter =
        declared.get(`${location}:${name}`) ?? (location === "path" ? sibling(name) : undefined);
      if (!parameter) return { types: ["string"] };
      if (parameter.value.schema !== undefined) {
        return convert(parameter.value.schema, child(parameter.pointer, "schema"), new Set());
      }
      if (parameter.value.content !== undefined) {
        report(
          "skipped",
          parameter.pointer,
          "parameter content",
          `parameter ${name} is described with content instead of a schema, so its value is not validated`,
        );
        return {};
      }
      return { types: ["string"] };
    };

    if (endpoint.pathParams.length > 0) {
      result.pathParams = makeExport(
        `${functionName}PathParams`,
        "path",
        {
          types: ["object"],
          properties: endpoint.pathParams.map((parameter) => ({
            name: parameter.name,
            schema: parameterSchema("path", parameter.name),
          })),
          required: endpoint.pathParams.map((parameter) => parameter.name),
        },
        `${typePrefix}PathParams`,
        `Path parameters of \`${functionName}\` (${label}).`,
        pointer,
      );
    }
    if (endpoint.queryParams.length > 0) {
      const required = endpoint.queryParams.filter((parameter) => parameter.required);
      result.query = makeExport(
        `${functionName}QueryParams`,
        "query",
        {
          types: ["object"],
          properties: endpoint.queryParams.map((parameter) => ({
            name: parameter.name,
            schema: parameterSchema("query", parameter.name),
          })),
          ...(required.length > 0 ? { required: required.map((parameter) => parameter.name) } : {}),
        },
        `${typePrefix}QueryParams`,
        `Query parameters of \`${functionName}\` (${label}).`,
        pointer,
      );
    }

    if (operation.requestBody !== undefined) {
      const body = resolveObject(operation.requestBody, child(pointer, "requestBody"));
      const content = isRecord(body.value.content) ? body.value.content : {};
      const multipart = content["multipart/form-data"];
      const json = content["application/json"];
      if (isRecord(multipart) && multipart.schema !== undefined) {
        report(
          "skipped",
          child(body.pointer, "content", "multipart/form-data"),
          "multipart/form-data",
          `the multipart body of ${functionName} is sent as a file upload and is not validated`,
        );
      } else if (
        isRecord(json) &&
        json.schema !== undefined &&
        endpoint.bodyTypeRef !== undefined
      ) {
        const schemaPointer = child(body.pointer, "content", "application/json", "schema");
        result.body = makeExport(
          `${functionName}Body`,
          "body",
          convert(json.schema, schemaPointer, new Set()),
          usableType(endpoint.bodyTypeRef),
          `Request body of \`${functionName}\` (${label}).`,
          schemaPointer,
        );
      }
    }

    if (
      options.responses &&
      endpoint.responseTypeRef !== undefined &&
      isRecord(operation.responses)
    ) {
      const responses = operation.responses;
      const status = ["200", "201", "default"].find((code) => responses[code] !== undefined);
      if (status !== undefined) {
        const response = resolveObject(responses[status], child(pointer, "responses", status));
        const json = isRecord(response.value.content)
          ? response.value.content["application/json"]
          : undefined;
        if (isRecord(json) && isRecord(json.schema)) {
          const schemaPointer = child(response.pointer, "content", "application/json", "schema");
          // The client returns `data` of a `{ code, data }` envelope, and so does the type.
          const isPlain = typeof json.schema.$ref !== "string" && json.schema.type !== "array";
          const unwrapped = isPlain ? maybeUnwrapEnvelope(json.schema) : json.schema;
          result.response = makeExport(
            `${functionName}Response`,
            "response",
            convert(
              unwrapped,
              unwrapped === json.schema
                ? schemaPointer
                : child(schemaPointer, "properties", "data"),
              new Set(),
            ),
            usableType(endpoint.responseTypeRef),
            `Response of \`${functionName}\` (${label}).`,
            schemaPointer,
          );
        }
      }
    }

    return result.body || result.query || result.pathParams || result.response ? result : undefined;
  };

  const operations = spec.endpoints
    .map(buildOperation)
    .filter((operation): operation is SchemaOperation => operation !== undefined);

  const exported = [
    ...Object.values(components),
    ...operations.flatMap((operation) => [operation.body, operation.response]),
  ].filter((entry): entry is SchemaExport => entry !== undefined);
  const typeImports = {
    types: options.hasTypesFile
      ? typeNames.filter((name) => exported.some((entry) => containsTypeName(entry.tsType, name)))
      : [],
    api: operations
      .flatMap((operation) => [operation.pathParams, operation.query])
      .filter((entry): entry is SchemaExport => entry !== undefined)
      .map((entry) => entry.tsType),
  };

  return { components, operations, typeImports, diagnostics };
}
