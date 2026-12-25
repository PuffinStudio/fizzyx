import { Context, type Effect } from "effect";
import type { CodeGenerator } from "./code-generator";
import type { OpenApiLoader } from "./openapi-loader";
import type { KnownGenerator } from "../domain/openapi-models";
import type { SchemaTarget } from "./schema-target";

export interface GeneratorRegistry {
  readonly getGenerator: (name: string) => Effect.Effect<CodeGenerator, Error>;
  readonly getLoader: (url: string) => OpenApiLoader;
  readonly listGenerators: () => KnownGenerator[];
  readonly getSchemaTarget: (name: string) => Effect.Effect<SchemaTarget, Error>;
  readonly listSchemaTargets: () => KnownGenerator[];
}

export const GeneratorRegistry = Context.Service<GeneratorRegistry>("GeneratorRegistry");
