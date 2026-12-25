# OpenAPI validation schemas

`fizzyx openapi generate --schemas standalone` writes `schemas.ts` beside the generated client:
the rules the OpenAPI document states for each request, as values an app can check input
against before sending. The README covers use. This page records why the output looks the way
it does and how to add another output.

## Decision

**Chosen: a dependency-free target (`standalone`).** Each schema is plain data in the
document's own keywords, and the file carries one small validator (about 340 lines of
TypeScript) that implements [Standard Schema](https://standardschema.dev) v1. A schema's type
is declared against the type fizzyx already emits (`Schema<CreatePetRequest>`), not inferred
from the rules.

Why:

- **Size where it matters.** The consumers are a WeChat mini program with a tight package
  limit and a React Native app on Hermes, each importing a few schemas out of hundreds. Measured
  with a real bundle (400 generated schemas in one file, one imported and run; minified /
  gzipped; esbuild 0.28 and rolldown 1.6 agree within a few percent):

  | Target                    | Bundle           | Hermes bytecode |
  | ------------------------- | ---------------- | --------------- |
  | standalone                | 5.2 KB / 2.0 KB  | 10 KB           |
  | Valibot 1.6.0             | 8.3 KB / 2.7 KB  | 16 KB           |
  | Zod 4.6.7, `zod/mini`     | 23.3 KB / 7.6 KB | 53 KB           |
  | Zod 4.6.7                 | 93 KB / 27 KB    | 213 KB          |
  | `@sinclair/typebox` 0.34  | 107 KB / 26 KB   | —               |
  | TypeBox 1.4.12            | 154 KB / 40 KB   | 543 KB          |
  | ArkType 3.0.11            | 397 KB / 132 KB  | 811 KB          |

  On the real console document (581 operations, 777 request-side schemas) importing one
  typical body schema costs 5.6 KB / 2.2 KB, three cost 6.9 KB / 2.6 KB.

- **Every keyword carried, in its own name.** The document uses `propertyNames`,
  `minProperties`, `uniqueItems`, `patternProperties`, `multipleOf` and unions beside the usual
  length and range rules. A validator that speaks JSON Schema keywords carries all of them, and
  an issue is `{ code: "maxLength", path: ["remark"], limit: 500 }` — the keyword, the path and
  the limit an app needs to write its own text. With a library, rules outside its built-ins
  become custom checks; Valibot's custom checks cannot attach a structured limit to the issue.

- **Types cannot drift.** Types inferred from a schema library would be a second type for the
  same request. Declaring the schema against the emitted type keeps one. Checked on the console
  document: the type the rules imply is assignable to fizzyx's type for 777 of 777 schemas.

- **Nothing to install or keep in step.** The output has no import outside the generated
  client, so there is no version range to match between fizzyx and the consumer project.

- **No runtime code generation.** The mini program runtime forbids `eval` and `new Function`.
  The standalone validator uses neither. Zod probes `new Function` once (caught, falls back);
  ArkType and TypeBox's compiler generate code and need their interpreted modes.

The cost: fizzyx owns a validator. Its guard in the repository is
`tests/openapi-schemas.test.ts`, which runs generated output. On 2026-12-25 it was also
compared once against Ajv 8 (draft 2020-12) over every request schema of two real documents:
40,275 generated cases for the console document and 12,587 for the app document, with no
disagreement. That comparison was a one-off script and is not part of the test suite.

**Rejected:**

- **Zod 4 / `zod/mini`.** Healthiest ecosystem by far, structured issues, Standard Schema. But
  4.5 times the standalone size in the small case. Its calls are also not marked pure, so
  the generator would have to annotate every nested call: without that, rolldown (the mobile
  app's bundler) kept all 400 schemas for one import, 282 KB against Valibot's 8.5 KB.
- **Valibot.** The closest alternative and the natural second target: small, marked pure,
  Standard Schema, actively released. It loses on issue detail for custom rules, on reporting
  a failed union at the union instead of the field, and on adding a dependency to gain 3 KB.
- **ArkType.** Too large for a mini program at any import count.
- **TypeBox.** 1.x does not implement Standard Schema; its value checker alone is 100 KB or
  more.

Versions and download figures were read from the npm registry on 2026-12-25.

## Shape of the output

- One named `export const` per schema, each a single `/*#__PURE__*/ schema({...})` call. No
  other top-level statement has an effect, so unused schemas are removed; measured with
  esbuild, rolldown and Bun's bundler.
- Names come from the request function: `<fn>Body`, `<fn>QueryParams`, `<fn>PathParams`,
  `<fn>Response`; a named component `Pet` is `petSchema`. They depend only on the document, so
  they are the same on every run.
- A rule set that repeats (an id pattern, a pagination object) is written once as an
  unexported constant and shared. This cut the console file from 1.2 MB to 0.48 MB.
- Components are declared before their users. A reference that closes a cycle is written as
  `() => petSchema` and followed when a value is checked, so recursive and mutually recursive
  schemas need no special handling by the caller.
- Patterns are regular expression literals compiled once when the module loads. Generation
  compiles each one first and refuses syntax that is missing from a supported runtime:
  lookbehind (JavaScriptCore before iOS 16.4) and inline modifiers (Hermes). The `u` flag is
  set only when the pattern uses `\p{…}`, `\P{…}` or `\u{…}`, as JSON Schema patterns written
  without it behave differently under it.
- Unions report the branch the value was meant for. The branch is chosen by the stated
  `discriminator`, or by a required property for which every branch lists its own values.

## What is reported instead of generated

Generation prints each of these with a JSON pointer into the document and still exits 0:

| Code                   | Meaning                                                                 |
| ---------------------- | ----------------------------------------------------------------------- |
| `unsupported-keyword`  | A restricting keyword the model does not carry (`if`, `contains`, …)    |
| `unchecked-format`     | A format with no built-in check; enforced once `registerFormat` is used |
| `invalid-pattern`      | The pattern does not compile                                            |
| `non-portable-pattern` | The pattern compiles here but not on every supported runtime            |
| `unresolved-ref`       | A reference that does not resolve, or recurses outside named components |
| `skipped`              | A multipart body, or an export renamed to avoid a clash                 |

Header and cookie parameters are not covered: the generated request functions do not take
them. `default` is not applied and no value is coerced.

With `--types-name false` the client declares no named types, so a schema whose type would
be a named one is declared as `Schema<unknown>`. The rules are the same.

## Adding a target

The generator has two halves, so a library target is an addition, not a rewrite:

1. `buildSchemaModel` (`src/use-cases/openapi-schema-model.ts`) reads the raw document and
   produces a `SchemaModel` (`src/domain/openapi-schema-models.ts`): exports, operations and a
   tree of `SchemaNode`s that is independent of any library. All naming, `$ref` handling,
   OpenAPI 3.0/3.1 differences, pattern checks and diagnostics live here.
2. A `SchemaTarget` (`src/ports/schema-target.ts`) turns the model into files. It declares the
   packages its output imports (`packages`, printed after generation as the package and range
   to install), the formats it checks itself and the names it reserves.

To add one, implement `SchemaTarget` in `src/adapters/`, register it in `SCHEMA_TARGETS` in
`src/adapters/bun-generator-registry.ts`, and report through a diagnostic any `SchemaNode`
field the library cannot express. `--schemas <name>` and `fizzyx openapi list` pick it up.
