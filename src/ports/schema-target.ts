import type { GeneratedFile } from "../domain/openapi-models";
import type {
  SchemaModel,
  SchemaTargetOptions,
  SchemaTargetPackage,
} from "../domain/openapi-schema-models";

/**
 * Renders a `SchemaModel` as source for one validation runtime. Adding a runtime means adding
 * one implementation of this interface; the model and the CLI stay as they are.
 *
 * What a target cannot enforce it declares here, so the model builder reports each affected
 * rule with its place in the document. `render` then has nothing left to leave out.
 */
export interface SchemaTarget {
  readonly name: string;
  readonly description: string;
  /** Packages the output imports. Empty when the output carries its own runtime. */
  readonly packages: ReadonlyArray<SchemaTargetPackage>;
  /** `format` values the output checks. Every other format is reported. */
  readonly checkedFormats: ReadonlySet<string>;
  /** Identifiers the output declares itself, which no generated export may take. */
  readonly reservedNames: ReadonlyArray<string>;
  render: (model: SchemaModel, options: SchemaTargetOptions) => GeneratedFile[];
}
