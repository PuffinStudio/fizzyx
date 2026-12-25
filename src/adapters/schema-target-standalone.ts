import type { GeneratedFile } from "../domain/openapi-models";
import type {
  JsonValue,
  SchemaExport,
  SchemaModel,
  SchemaNode,
  SchemaPattern,
  SchemaTargetOptions,
} from "../domain/openapi-schema-models";
import type { SchemaTarget } from "../ports/schema-target";
import runtimeTemplate from "../templates/openapi-schemas/standalone-runtime.ts.txt" with { type: "text" };

/** Type names the runtime declares. One of them is renamed when the document uses it too. */
const RUNTIME_TYPES = [
  "Schema",
  "SchemaIssue",
  "SchemaIssueCode",
  "SchemaNode",
  "SchemaRef",
  "SchemaResult",
];

const RUNTIME_VALUES = [
  "check",
  "formats",
  "hasOwn",
  "isDate",
  "isObject",
  "isTime",
  "registerFormat",
  "same",
  "schema",
  "typeOf",
  "validate",
];

const LINE_WIDTH = 100;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

/** `__proto__: x` in an object literal sets the prototype instead of defining a property. */
const renderKey = (name: string): string =>
  name === "__proto__" ? '["__proto__"]' : IDENTIFIER.test(name) ? name : JSON.stringify(name);

const patternKey = (pattern: SchemaPattern): string => `/${pattern.source}/${pattern.flags}`;

/** FNV-1a. Names taken from content stay the same when the rest of the document changes. */
const hash = (text: string): string => {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 0x01000193);
  }
  return (value >>> 0).toString(36).padStart(7, "0");
};

const childrenOf = (node: SchemaNode): SchemaNode[] =>
  [
    node.items,
    node.additionalProperties,
    node.propertyNames,
    node.not,
    ...(node.prefixItems ?? []),
    ...(node.properties ?? []).map((property) => property.schema),
    ...(node.patternProperties ?? []).map((property) => property.schema),
    ...(node.allOf ?? []),
    ...(node.anyOf ?? []),
    ...(node.oneOf ?? []),
  ].filter((child): child is SchemaNode => typeof child === "object");

/** A node shorter than this is written out wherever it occurs. */
const SHARED_MIN_LENGTH = 48;

interface NodeInfo {
  /** Equal for two nodes exactly when they state the same rules. */
  id: number;
  /** Rough length of the node written out in full. */
  length: number;
  /** Hash of the full content, for a name that only changes when the rules do. */
  digest: string;
}

/**
 * Gives structurally equal nodes the same id. Documents repeat the same inline schema in many
 * operations; a repeated node is then declared once and referred to by name.
 */
const internNodes = (roots: SchemaNode[]): Map<SchemaNode, NodeInfo> => {
  const infos = new Map<SchemaNode, NodeInfo>();
  const byKey = new Map<string, NodeInfo>();
  const intern = (node: SchemaNode): NodeInfo => {
    const known = infos.get(node);
    if (known) return known;
    const children = childrenOf(node).map(intern);
    // The node's own keywords, with each child replaced by its id or its digest.
    const describe = (label: (info: NodeInfo) => string): string =>
      JSON.stringify(node, (key, value: unknown) => {
        const child = key === "" ? undefined : infos.get(value as SchemaNode);
        return child ? label(child) : value;
      });
    const key = describe((info) => `#${info.id}`);
    const info = byKey.get(key) ?? {
      id: byKey.size,
      length: key.length + children.reduce((sum, child) => sum + child.length, 0),
      digest: hash(describe((child) => child.digest)),
    };
    byKey.set(key, info);
    infos.set(node, info);
    return info;
  };
  for (const root of roots) intern(root);
  return infos;
};

const renderValue = (value: JsonValue): string => JSON.stringify(value);

function renderSchemas(model: SchemaModel, options: SchemaTargetOptions): string {
  const imported = new Set([...model.typeImports.types, ...model.typeImports.api]);
  // A document may name a type `Schema`. The runtime's own type then takes another local
  // name and is still exported under the usual one.
  const renamed = RUNTIME_TYPES.filter((name) => imported.has(name));
  const local = (name: string): string => (renamed.includes(name) ? `${name}_` : name);
  let runtime = runtimeTemplate.trimEnd();
  for (const name of renamed) {
    runtime = runtime
      .replace(new RegExp(`^export (interface|type) ${name}\\b`, "m"), `$1 ${name}`)
      .replace(new RegExp(`\\b${name}\\b`, "g"), `${name}_`);
  }

  const componentKeys = Object.keys(model.components).sort();
  const operationExports = model.operations.flatMap((operation) =>
    [operation.pathParams, operation.query, operation.body, operation.response].filter(
      (entry): entry is SchemaExport => entry !== undefined,
    ),
  );
  const roots = [
    ...componentKeys.map((key) => model.components[key]!.schema),
    ...operationExports.map((entry) => entry.schema),
  ];
  const infos = internNodes(roots);
  const infoOf = (node: SchemaNode): NodeInfo => infos.get(node)!;
  const shareable = (node: SchemaNode): boolean =>
    node.ref === undefined && infoOf(node).length >= SHARED_MIN_LENGTH;

  // A node is shared when it would be written out more than once. What sits inside a shared
  // node is written once, in its declaration, so it is counted once.
  const uses = new Map<number, number>();
  const sample = new Map<number, SchemaNode>();
  const countUses = (node: SchemaNode): void => {
    const { id } = infoOf(node);
    const seen = uses.get(id) ?? 0;
    uses.set(id, seen + 1);
    sample.set(id, node);
    if (seen > 0 && shareable(node)) return;
    for (const next of childrenOf(node)) countUses(next);
  };
  for (const root of roots) countUses(root);
  const sharedNames = new Map<number, string>();
  const takenShared = new Set<string>();
  for (const [id, node] of [...sample].sort((a, b) => a[0] - b[0])) {
    if ((uses.get(id) ?? 0) < 2 || !shareable(node)) continue;
    const { digest } = infoOf(node);
    // The name says what kind of value it is, so a reader need not look every one up.
    const hint = (node.format ?? node.types?.[0] ?? "value").replace(/[^A-Za-z0-9]+/g, "_");
    let name = `shared_${hint}_${digest}`;
    for (let salt = 1; takenShared.has(name); salt += 1) {
      name = `shared_${hint}_${hash(digest + salt)}`;
    }
    takenShared.add(name);
    sharedNames.set(id, name);
  }

  // Declarations in dependency order: a component or shared node comes after what it uses.
  // A cycle is closed by reading the other component lazily, never by reordering.
  type Declaration =
    | { kind: "component"; key: string }
    | { kind: "shared"; id: number; node: SchemaNode };
  const declarations: Declaration[] = [];
  const visited = new Set<string>();
  const visitNode = (node: SchemaNode, isDeclared: boolean): void => {
    const { id } = infoOf(node);
    if (!isDeclared && sharedNames.has(id)) {
      if (visited.has(`shared:${id}`)) return;
      visited.add(`shared:${id}`);
      visitNode(node, true);
      declarations.push({ kind: "shared", id, node });
      return;
    }
    if (node.ref !== undefined) visitComponent(node.ref);
    for (const next of childrenOf(node)) visitNode(next, false);
  };
  const visitComponent = (key: string): void => {
    if (visited.has(`component:${key}`) || !model.components[key]) return;
    visited.add(`component:${key}`);
    visitNode(model.components[key]!.schema, false);
    declarations.push({ kind: "component", key });
  };
  for (const key of componentKeys) visitComponent(key);
  for (const entry of operationExports) visitNode(entry.schema, false);

  // A pattern used more than once is declared once, under a name taken from its content.
  const patternUses = new Map<string, number>();
  const count = (pattern: SchemaPattern): void => {
    patternUses.set(patternKey(pattern), (patternUses.get(patternKey(pattern)) ?? 0) + 1);
  };
  const countPatterns = (node: SchemaNode, isDeclared: boolean): void => {
    if (!isDeclared && sharedNames.has(infoOf(node).id)) return;
    if (node.pattern) count(node.pattern);
    for (const property of node.patternProperties ?? []) count(property.pattern);
    for (const next of childrenOf(node)) countPatterns(next, false);
  };
  for (const declaration of declarations) {
    if (declaration.kind === "shared") countPatterns(declaration.node, true);
    else countPatterns(model.components[declaration.key]!.schema, false);
  }
  for (const entry of operationExports) countPatterns(entry.schema, false);
  const patternNames = new Map<string, string>();
  const takenNames = new Set<string>();
  for (const literal of [...patternUses.keys()].sort()) {
    if ((patternUses.get(literal) ?? 0) < 2) continue;
    let name = `pattern_${hash(literal)}`;
    for (let salt = 1; takenNames.has(name); salt += 1) name = `pattern_${hash(literal + salt)}`;
    takenNames.add(name);
    patternNames.set(literal, name);
  }
  const renderPattern = (pattern: SchemaPattern): string =>
    patternNames.get(patternKey(pattern)) ?? patternKey(pattern);

  const defined = new Set<string>();
  const renderRef = (key: string): string => {
    const name = model.components[key]!.name;
    // Inside a cycle the other schema is not initialised yet, so it is read when used.
    return defined.has(key) ? name : `() => ${name}`;
  };

  /** One line when it fits, otherwise one item per line. `indent` is that of the first line. */
  const renderList = (items: string[], indent: string, brackets: "[]" | "{}"): string => {
    const [open, close] = brackets;
    const pad = brackets === "{}" ? " " : "";
    const inline = `${open}${pad}${items.join(", ")}${pad}${close}`;
    if (!inline.includes("\n") && indent.length + inline.length <= LINE_WIDTH) return inline;
    return `${open}\n${items.map((item) => `${indent}  ${item},`).join("\n")}\n${indent}${close}`;
  };

  const renderNode = (node: SchemaNode, indent: string, isDeclaration = false): string => {
    const shared = isDeclaration ? undefined : sharedNames.get(infoOf(node).id);
    if (shared !== undefined) return shared;
    if (node.ref !== undefined) {
      const ref = renderRef(node.ref);
      return node.nullable ? `{ nullable: true, allOf: [${ref}] }` : ref;
    }
    const inner = `${indent}  `;
    const fields: string[] = [];
    const add = (key: string, value: string | undefined): void => {
      if (value !== undefined) fields.push(`${key}: ${value}`);
    };
    const number = (value: number | undefined): string | undefined =>
      value === undefined ? undefined : String(value);
    const sub = (value: SchemaNode | false | undefined): string | undefined =>
      value === undefined ? undefined : value === false ? "false" : renderNode(value, inner);
    const list = (values: SchemaNode[] | undefined): string | undefined =>
      values === undefined
        ? undefined
        : renderList(
            values.map((value) => renderNode(value, `${inner}  `)),
            inner,
            "[]",
          );

    add("nullable", node.nullable ? "true" : undefined);
    if (node.types) {
      add(
        "type",
        node.types.length === 1 ? JSON.stringify(node.types[0]) : JSON.stringify(node.types),
      );
    }
    add("enum", node.enum ? renderList(node.enum.map(renderValue), inner, "[]") : undefined);
    add("const", node.const ? renderValue(node.const.value) : undefined);
    add("minLength", number(node.minLength));
    add("maxLength", number(node.maxLength));
    add("pattern", node.pattern ? renderPattern(node.pattern) : undefined);
    add("format", node.format === undefined ? undefined : JSON.stringify(node.format));
    add("minimum", number(node.minimum));
    add("maximum", number(node.maximum));
    add("exclusiveMinimum", number(node.exclusiveMinimum));
    add("exclusiveMaximum", number(node.exclusiveMaximum));
    add("multipleOf", number(node.multipleOf));
    add("items", sub(node.items));
    add("prefixItems", list(node.prefixItems));
    add("minItems", number(node.minItems));
    add("maxItems", number(node.maxItems));
    add("uniqueItems", node.uniqueItems ? "true" : undefined);
    if (node.properties) {
      add(
        "properties",
        renderList(
          node.properties.map(
            (property) =>
              `${renderKey(property.name)}: ${renderNode(property.schema, `${inner}  `)}`,
          ),
          inner,
          "{}",
        ),
      );
    }
    add(
      "required",
      node.required ? renderList(node.required.map(renderValue), inner, "[]") : undefined,
    );
    add("additionalProperties", sub(node.additionalProperties));
    if (node.patternProperties) {
      add(
        "patternProperties",
        renderList(
          node.patternProperties.map(
            (property) =>
              `[${renderPattern(property.pattern)}, ${renderNode(property.schema, `${inner}  `)}]`,
          ),
          inner,
          "[]",
        ),
      );
    }
    add("propertyNames", sub(node.propertyNames));
    add("minProperties", number(node.minProperties));
    add("maxProperties", number(node.maxProperties));
    add("allOf", list(node.allOf));
    add("anyOf", list(node.anyOf));
    add("oneOf", list(node.oneOf));
    add("not", sub(node.not));
    add(
      "discriminator",
      node.discriminator === undefined ? undefined : JSON.stringify(node.discriminator),
    );

    if (fields.length === 0) return "{}";
    return renderList(fields, indent, "{}");
  };

  const lines: string[] = [
    "// Generated by fizzyx. Do not edit.",
    "//",
    "// Validation schemas for the requests in this client, one export per schema.",
    "// Target: standalone. Needs no package: the validator below is the whole runtime.",
    "",
  ];
  if (options.typesImportPath && model.typeImports.types.length > 0) {
    lines.push(
      `import type { ${model.typeImports.types.join(", ")} } from "${options.typesImportPath}"`,
    );
  }
  if (model.typeImports.api.length > 0) {
    lines.push(
      `import type { ${model.typeImports.api.join(", ")} } from "${options.apiImportPath}"`,
    );
  }
  lines.push("", runtime, "");
  if (renamed.length > 0) {
    lines.push(`export type { ${renamed.map((name) => `${name}_ as ${name}`).join(", ")} }`, "");
  }

  for (const [literal, name] of patternNames) lines.push(`const ${name} = ${literal}`);
  if (patternNames.size > 0) lines.push("");

  const renderExport = (entry: SchemaExport, isComponent: boolean): void => {
    const target = entry.schema.ref === undefined ? undefined : model.components[entry.schema.ref];
    let value: string;
    if (target && !entry.schema.nullable && target.tsType === entry.tsType && !isComponent) {
      // The export is a component as it stands, so it is that component.
      value = target.name;
    } else if (target && !entry.schema.nullable) {
      value = `/*#__PURE__*/ schema({ allOf: [${renderRef(entry.schema.ref!)}] })`;
    } else {
      value = `/*#__PURE__*/ schema(${renderNode(entry.schema, "")})`;
    }
    lines.push(
      `/** ${entry.summary.replace(/\*\//g, "*\\/")} */`,
      `export const ${entry.name}: ${local("Schema")}<${entry.tsType}> = ${value}`,
      "",
    );
  };

  for (const declaration of declarations) {
    if (declaration.kind === "shared") {
      const name = sharedNames.get(declaration.id)!;
      lines.push(
        `const ${name}: ${local("SchemaNode")} = ${renderNode(declaration.node, "", true)}`,
        "",
      );
    } else {
      renderExport(model.components[declaration.key]!, true);
      defined.add(declaration.key);
    }
  }
  for (const entry of operationExports) renderExport(entry, false);

  return lines.join("\n");
}

export const standaloneSchemaTarget: SchemaTarget = {
  name: "standalone",
  description: "Dependency-free validators with a Standard Schema v1 interface",
  packages: [],
  checkedFormats: new Set(["date", "date-time", "time", "uuid"]),
  reservedNames: RUNTIME_VALUES,
  render: (model: SchemaModel, options: SchemaTargetOptions): GeneratedFile[] => [
    { path: options.schemasName, content: renderSchemas(model, options) },
  ],
};
