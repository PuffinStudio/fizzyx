export const formatGeneratedOutput = (filesLength: number, outputDir: string): string =>
  `generated ${filesLength} file(s) to ${outputDir}`;

export const formatGeneratedDetails = (endpointsCount: number, typesCount: number): string =>
  `endpoints: ${endpointsCount}  types: ${typesCount}`;

export const formatNoGenerators = (): string => "(no generators available)";

export const formatGeneratorsHeader = (): string => "available generators:";

export const formatGeneratorItem = (name: string, description: string): string =>
  `  ${name}  ${description}`;

export const formatPostGenCommand = (command: string): string => `running: ${command}`;

export const formatGeneratingClientMessage = (): string => "Generating client...";

export const formatOpenApiInitMessage = (): string =>
  "Writing OpenAPI config scaffold to .fizzyx.yaml...";

export const formatOpenApiInitDone = (): string =>
  "OpenAPI config scaffold written to .fizzyx.yaml";

export const formatOpenApiInitSkipped = (): string =>
  `openapi config already exists. Use --force to replace it`;

export const formatSchemasSummary = (schemas: {
  target: string;
  file: string;
  packages: ReadonlyArray<{ name: string; range: string }>;
  exports: Record<string, number>;
}): string => {
  const total = Object.values(schemas.exports).reduce((sum, count) => sum + count, 0);
  const kinds = Object.entries(schemas.exports)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${count} ${kind}`)
    .join(", ");
  const needs =
    schemas.packages.length > 0
      ? `install ${schemas.packages.map((pkg) => `${pkg.name}@${pkg.range}`).join(", ")} in the project that imports it`
      : "no package to install";
  return `schemas: ${total} export(s) in ${schemas.file} (${kinds || "none"}); target ${schemas.target}, ${needs}`;
};

const DIAGNOSTIC_LABELS: Record<string, string> = {
  "unsupported-keyword": "not enforced, unsupported keyword",
  "unchecked-format": "not enforced until registered, format",
  "invalid-pattern": "not enforced, pattern does not compile",
  "non-portable-pattern": "not enforced, pattern is not portable",
  "unresolved-ref": "not validated, unresolved $ref",
  skipped: "skipped",
};

const SHOWN_POINTERS = 3;

/** One line per rule and subject, with where it occurs, so thousands of repeats stay readable. */
export const formatSchemaDiagnostics = (
  diagnostics: ReadonlyArray<{ code: string; pointer: string; subject: string; message: string }>,
): string[] => {
  const groups = new Map<
    string,
    { code: string; subject: string; message: string; pointers: string[] }
  >();
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.code}\u0000${diagnostic.subject}`;
    const group = groups.get(key) ?? {
      code: diagnostic.code,
      subject: diagnostic.subject,
      message: diagnostic.message,
      pointers: [],
    };
    group.pointers.push(diagnostic.pointer);
    groups.set(key, group);
  }
  return [...groups.values()].map((group) => {
    const shown = group.pointers.slice(0, SHOWN_POINTERS).join("  ");
    const rest = group.pointers.length - SHOWN_POINTERS;
    const label = DIAGNOSTIC_LABELS[group.code] ?? group.code;
    return `schemas: ${label} ${JSON.stringify(group.subject)} at ${group.pointers.length} place(s): ${shown}${rest > 0 ? `  (+${rest} more)` : ""}\n    ${group.message}`;
  });
};

export const formatSchemaTargetsHeader = (): string => "available schema targets (--schemas):";
