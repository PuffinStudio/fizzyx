---
"@puffinstudio/fizzyx": minor
---

`fizzyx openapi generate --schemas standalone` also writes `schemas.ts`: the rules the OpenAPI document states for each request body, query and path parameter set (lengths, patterns, value lists, bounds, required fields, unions), one tree-shakeable export per schema named after its request function (`createPetBody`, `createPetQueryParams`, `createPetPathParams`). `validate(schema, value)` returns the typed value or a list of issues with the rule, the field path and the limit, and every schema implements Standard Schema v1. The file needs no package and uses no `eval`. `--schemas-name` renames the file and `--schemas-responses` adds response schemas; the same options work in `.fizzyx.yaml` as `schemas`, `schemasName` and `schemasResponses`. Rules that cannot be carried over (unknown formats, non-portable patterns, unsupported keywords) are listed after generation. Output is unchanged when the flag is absent.
