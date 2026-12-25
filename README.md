# fizzyx

> CLI tool for Fizzy board workflow, OSS/S3-compatible storage, and OpenAPI client generation.

<img src="./docs/images/fizzyx-logo.webp" alt="fizzyx logo" width="120" />

## Install

```sh
bun add -g @puffinstudio/fizzyx
```

## Flow Commands

Use `.fizzyx.yaml` as the project config file for board and workflow settings.

```sh
fizzyx flow work [--agent]
fizzyx flow list [--indexed-by <lane>] [--search <terms>] [--json [--full]]
fizzyx flow search "<query>" [--all-boards] [--json [--full]]
fizzyx flow columns
fizzyx flow create --draft
fizzyx flow create "<title>" --desc <draft-path>
fizzyx flow create "<title>" --assign <user> --desc <draft-path>
fizzyx flow edit <card> --draft
fizzyx flow edit <card> [--title "<title>"] [--desc <file|->] [--drop-attachments]
fizzyx flow assign <card> <user>
fizzyx flow comment <card> "<single-line body>"
fizzyx flow comment <card> --body-file <markdown-file|->
fizzyx flow comment <card> "<body>" --attach <file> [--attach <file>]
fizzyx flow comment <card> --edit <comment-id> --body-file <markdown-file> [--no-prefix] [--drop-attachments]
fizzyx flow show <card> [--check <n> | --uncheck <n>] [--json [--full]]
fizzyx flow step add <card> "<text>"
fizzyx flow step rename <card> <n> "<text>"
fizzyx flow step remove <card> <n>
fizzyx flow move <card> <column-id-or-name>
fizzyx flow start <card>
fizzyx flow review <card>
fizzyx flow done <card> ["<closing note>"] [--complete-steps]
fizzyx flow reopen <card>
fizzyx flow block <card> "<reason>"
fizzyx flow unblock <card> "<reason>"
fizzyx flow untriage <card>
fizzyx flow doctor
fizzyx flow repair
```

`flow done` requires all steps to be complete (or `--complete-steps`) and closes the card. It needs no commit or branch reference and never reads git; the optional second argument is a free-text note recorded as a `done:` comment.
`flow work --agent` prints at most eight lines: your in-progress cards with their step progress and next unchecked step, then the next card.
`flow edit` requires a `## Steps` list only for a card that already has steps; a document card without steps can be updated from any description.
`flow create` expects the standard draft shape with a `## Steps` task list; generate it with `flow create --draft` instead of passing plain text.
`flow create` does not assign by default. Use `--assign <user>` while creating or `flow assign <card> <user>` afterwards.
Drafts are stored outside the worktree in Git-local state (or the user state directory outside a Git repository). `flow edit <card> --draft` rebuilds one from the remote card.
`flow edit` updates the title, description, or both. Description input accepts a standard card draft file or `-` for stdin and synchronizes its `## Steps` task list. Steps are matched by their text, not their position: a step whose text is unchanged keeps its tick (even if the draft shows it open; reopen one with `flow show --uncheck`), `[x]` in the draft ticks it, a reworded step is updated in place, and a step added in the middle of the list is appended at the end.
`flow step add|rename|remove` changes one step and nothing else. Prefer it to `flow edit --desc` when only the checklist changes: the description is not read back or rewritten. `<n>` is the 1-based position shown by `flow show`.
`flow columns` lists the real columns and IDs on the configured board. `flow move` is the column-agnostic primitive for custom Fizzy boards. `flow start` uses the configured `in_progress` column; `flow review` is a convenience command for the built-in REVIEW preset.
`flow move` also accepts the Fizzy system targets `maybe`/`triage` and `not-now`; closing remains guarded by `flow done`.
`flow list` filters cards on the configured board, while `flow search` uses Fizzy full-text search and filters results back to the project board unless `--all-boards` is passed. `flow comment` records a standardized note and renders safe Markdown as Fizzy rich text; use `--body-file -` for multiline stdin.
`flow comment --no-prefix` posts the body exactly as written, without the standard `note:` prefix.

### Images, files and highlights

Comments (`flow comment`, including `--edit`) and card descriptions (`flow create --desc`, `flow edit --desc`) accept three extras in their Markdown:

```markdown
![Cart recommendations](shots/cart.png)

[Client feedback](attach:docs/feedback.docx)

Answer: ==A== yellow highlight (Fizzy's default)
Decision: ==ship Friday=={green} coloured highlight
Confirmed: ==A=={text:red} coloured text, as the Fizzy editor's text colour
```

- A local image (`png`, `jpg`/`jpeg`, `gif`, `webp`) is uploaded to Fizzy and embedded as an attachment; the alt text becomes its caption. Paths resolve relative to the Markdown file, or to the current directory for `-`/stdin and inline bodies. Encode spaces as `%20`. `http(s)` images are left untouched.
- `[name](attach:<path>)` uploads a local file as an attachment: `pdf`, `doc`, `docx`, `xls`, `xlsx`, `ppt`, `pptx`, `wps`, `et`, `dps`, `csv`, `txt`, `md`, `zip`. Paths resolve as for images. The file keeps its name; link text that differs from the name becomes its caption. A link without `attach:` is never uploaded. `![…](…)` is for images only.
- `--attach <file>` appends an image or a file of these types to a comment without editing the Markdown.
- Images and `attach:` files must stay inside the Markdown file's directory (or the current directory for `-`/stdin and inline bodies), after resolving `..` and symlinks, must be of a listed type (an image also by its content), and must be at most 20 MB, so Markdown from elsewhere cannot upload `~/.ssh` keys or `.env` files. Pass `--allow-image-paths-outside` to use images and files from other directories (for example with `flow edit --draft`, whose drafts live outside the worktree). Files named with `--attach` are always allowed.
- Every file is checked before anything is uploaded or posted: a refused or missing file fails the command and nothing is posted.
- Colours: `yellow`, `orange`, `red`, `magenta`, `purple`, `blue`, `green`, `sand`, `gray`. `{colour}` sets the highlight background, `{text:colour}` sets the text colour. They are written as the same `<mark>` markup the Fizzy editor stores, so they render in light and dark themes and stay editable in Fizzy. Highlights are not applied inside code.
- Highlights, links, bold/italic, inline code and heading levels already on a card are not carried into `flow show` output or a `flow edit --draft` draft, which are plain Markdown text; re-add them in the draft before applying it. Attachments and code blocks are carried (see below). Remote text that looks like a link, image, HTML tag or code fence is printed escaped (`[x]\(y)`, `&lt;img`), so writing a draft back never uploads a local file that someone else's text names.

### Attachments already on a card

An image or file that is already attached to a card description or comment is printed by `flow show`, `flow show --json` and `flow edit --draft` as one reference:

```text
![Cart recommendations](fizzy-attachment:eyJfcmFpbHMiOnsiZGF0YSI6…--5d1c0e…)
[spec.pdf](fizzy-attachment:eyJfcmFpbHMiOnsiZGF0YSI6…--9a77b2… (88 KB))
```

- A file's size, and its name when a caption hides it, follow the id in parentheses. They are information only and are ignored on write.
- Keep the reference (the whole id, on one line) and `flow edit --desc` / `flow comment --edit` writes the same attachment back: nothing is uploaded again. Move the line to move the attachment; change the text in brackets to change its caption.
- An edit whose new text leaves out an attachment the card has is refused, with the missing attachments listed and nothing changed. Put the reference lines back, or pass `--drop-attachments` to remove them on purpose.
- In an edit, a reference must name an attachment of the text being edited. A cut-off or mistyped id fails the command instead of being written as text. `flow create` and a new `flow comment` accept any well-formed reference, so an attachment can be reused elsewhere.
- A reference inside a code block or inline code is left as text.

`flow reopen`, `flow unblock`, and `flow untriage` provide the inverse lifecycle actions. Unblock returns the card to the configured default column; untriage returns it to Fizzy's system Maybe state.
Flow commands print compact text by default, which is the cheapest form for an agent to read. High-frequency commands also accept `--json` and return a single-line `ok`/`data`/`summary` envelope with next-action breadcrumbs. Card lists in JSON are lean (`number`, `title`, `column`, `assignees`, `steps: { done, total }`) and `flow show --json` carries the description once, as the Markdown `flow edit --desc` accepts back; add `--full` for every field as Fizzy returns it. With `--json` nothing but the JSON document is printed: progress lines are left out even on stderr, so `2>&1 | jq` works.
Set `flow.card.language: zh-CN` in `.fizzyx.yaml` to have the built-in card template and the generated `AGENTS.md` instruction ask for card content in Simplified Chinese (default `en`). Headings such as `## Steps` stay English, CLI output is unaffected, and a project-local `.agents/skills/fizzyx/CARD_TEMPLATE.md` still wins.
`flow.wip_limit` (default 20) caps the in-progress cards of the token's user on the board.
Normal flow commands never create or rename board columns. When `flow:` is missing, explicit `fizzyx init` installs the bundled preset; custom boards can map their existing default and in-progress column IDs in `.fizzyx.yaml` and use `flow move` for all other transitions.
`flow improve` is retained as a deprecated compatibility alias; use `fizzyx skill run improve-codebase` for the actual codebase workflow.

On successful initialization, `fizzyx init` also creates `AGENTS.md` when it is missing or
updates a marker-delimited FizzyX development workflow section in the existing file. Other
project instructions are preserved, and repeated initialization does not duplicate the section.

Agent loop for card-backed code work:

```sh
fizzyx flow work --agent                 # what is in progress, what is next
fizzyx flow show <card>
fizzyx flow start <card>
fizzyx dev start <slug> --kind <feature|fix|hotfix|ops|chore|docs> --worktree --agent   # one worktree per sub-task; cd to worktree_path
fizzyx flow show <card> --check <n>      # tick a step once its work is on the base branch
fizzyx flow step add <card> "<text>"     # change the checklist without rewriting the description
fizzyx flow done <card>
```

Use `fizzyx skill ...` for bundled skills and project pins. Use flow commands for repair and health checks.

![Flow command lifecycle](./docs/images/flow-workflow.webp)

## Dev Commands (AI Agent Git Workflow)

Use these for guard-railed branching and promotion checks (documented in
`docs/ai-agent-git-workflow.md`):

```sh
fizzyx dev status --agent
fizzyx dev start <slug> --kind <feature|fix|hotfix|ops|chore|docs> [--card <id>]
fizzyx dev sync
fizzyx dev checkpoint [--message <message>]
fizzyx dev baseline <show|accept>
fizzyx dev ready [--agent] [--full]
fizzyx dev promote <source> --to <environment|main> --dry-run
fizzyx dev cleanup [--confirm-delete]
fizzyx dev doctor [--agent] [--verbose]
```

`dev start --worktree` creates the branch in `.git/fizzyx/worktrees/<branch>` and works from a checkout with uncommitted changes, which it never touches.
`dev doctor` prints section counts and names only the branches holding commits that are on no remote and not on the base (`local_only`); `--verbose` lists every section. It recognises branches whose commits were cherry-picked onto the base as integrated.
`dev cleanup` previews exactly which branches `--confirm-delete` would remove and why. Only work-role branches (built-in prefixes or `dev.branch_prefixes`) are deleted; a cherry-picked branch is pinned at `refs/fizzyx/deleted/<branch>` first and can be restored with `git branch <branch> refs/fizzyx/deleted/<branch>`.
`dev ready` prints `checks: none configured` when the project sets no `dev.checks.ready`, because it then verifies branch state only.

Branch/card associations live in local Git config. Unchanged pre-existing worktree files may be accepted with `dev baseline accept`; readiness receipts are stored under `.git/fizzyx/` and are invalidated when HEAD changes. `.fizzyx.yaml` remains shared project policy only.

Production promotions stay guarded:

```sh
fizzyx dev promote <source> --to main --dry-run   # preview + blocking checks
fizzyx dev promote <source> --to main --apply --confirm-production
```

## Skill Commands

```sh
fizzyx skill list
fizzyx skill init --project
fizzyx skill init --global
fizzyx skill add <source>
fizzyx skill remove <name>
fizzyx skill update [name] [--global]
fizzyx skill info <name>
fizzyx skill run <name>
fizzyx skill doctor
fizzyx skill migrate --check
fizzyx skill migrate --apply
```

The bundled `coding-standards` skill covers repository-aware code style, code quality,
naming, and safe tool usage. The aliases `code-style`, `code-quality`, `naming`, and
`tool-usage` all resolve to that single skill. It includes a conditional TypeScript, React,
Bun/pnpm, and OXC profile while leaving exact scripts and framework policy to each project.

Built-in skills remain available from the fizzyx release without installation. Top-level
`fizzyx init` maintains the project's `AGENTS.md` instructions but does not copy skills. Use `skill init --project` for `.agents/skills`, or
`skill init --global` for `~/.agents/skills`; initialization preserves existing files.
`skill add <source>` records a project pin and materializes that skill in the project.
`skill update [name]` refreshes project files by default; pass `--global` explicitly for
the global copy.

![Skill command workflow](./docs/images/skill-workflow.webp)

## Planner Dashboard

Start a local planner dashboard backed directly by the Fizzy API:

```sh
fizzyx planner start
fizzyx planner snapshot
```

![Planner dashboard workflow](./docs/images/planner-workflow.webp)

`planner snapshot` prints the same JSON used by the web dashboard. Project workflow uses `BACKLOG → READY → IN PROGRESS → REVIEW → DONE`, with `DONE` coming from closed cards and `BLOCKED` from Not Now/postponed cards.

Planner conventions use tags for filtering:

```text
priority:p0 priority:p1 priority:p2
type:bug type:feature type:chore type:blocker
area:frontend area:api phase:integration
```

Cards can also include frontmatter for richer project details:

```md
---
priority: P1
type: feature
owner: ellen
depends_on: [123]
---
```

`api_status:*` and `skill:*` are not standard tags in 1.0 and are treated as free-form tags only.

## OSS Commands

Manage S3-compatible object storage (Alibaba Cloud OSS, AWS S3, MinIO, etc.).

### Setup

```sh
# Interactive — prompts for keys, stores in OS keychain
fizzyx oss setup

# With explicit config (keys are prompted separately)
fizzyx oss setup --env dev --endpoint https://oss-cn-beijing.aliyuncs.com --region cn-beijing --local-dir ./public [--bucket my-bucket] [--remote-prefix assets]

# Configure keys for an existing environment
fizzyx oss setup --env dev
```

- `--endpoint` and `--region` are required
- `--bucket` is optional — omit if your endpoint already includes the bucket name (e.g. `https://my-bucket.oss-cn-beijing.aliyuncs.com`)
- `--remote-prefix` is optional — omit to upload to bucket root
- Credentials are stored in OS keychain via `Bun.secrets`, never in config files or shell history
- Without `--env`, keys are stored as `default` — all environments fall back to it

![OSS command workflow](./docs/images/oss-workflow.webp)

### Sync

Upload local files to the remote bucket:

```sh
fizzyx oss sync [--env dev] [--full] [--no-urls] [--verify]
```

- `--env`: environment name (default: `dev`)
- `--full`: ignore cached manifest, force full re-upload
- `--no-urls`: suppress file URL output
- `--verify`: check remote existence before skipping (re-upload if deleted remotely)

Sync uses a two-stage check (mtime+size → SHA-256 hash) to skip unchanged files. The manifest is stored at `.fizzyx/oss-manifest.json` and can be committed for team sharing.

During sync, a live progress bar shows current file, progress, and status:

```
  ◐ dev [████░░░░░░░░░░░░] 25%  ↑ filename.jpg
```

### List

List objects in the remote bucket in a tree view with file sizes:

```sh
fizzyx oss ls [--env dev] [--prefix assets/]
```

```
└── assets/
    └── Monkey_D._Luffy_Anime_Post_Timeskip_Infobox.webp  126.2 KB
```

- `--prefix`: filter objects by key prefix

### Status

Show sync status (pending uploads, manifest info):

```sh
fizzyx oss status [--env dev]
```

List exact pending files without uploading:

```sh
fizzyx oss status --files
```

## OpenAPI Commands

Generate a typed API client from an OpenAPI spec.

### Generate

```sh
fizzyx openapi generate -i <url|path> -o <dir> -c wx
```

Options:

| Flag                       | Description                                             |
| -------------------------- | ------------------------------------------------------- |
| `-i, --input <url\|path>`  | OpenAPI spec URL or file path (JSON/YAML)               |
| `-o, --output <dir\|file>` | Output directory (or `.ts` path for custom api name)    |
| `-c, --client <name>`      | Client target (`wx`)                                    |
| `--api-name <name>`        | API filename (default: `api.ts`)                        |
| `--types-name <name>`      | Types filename (default: `types.ts`, `false` to inline) |
| `--runtime-name <name>`    | Runtime filename (default: `wx-request.ts`)             |
| `--schemas <target>`       | Also generate validation schemas (`standalone`)         |
| `--schemas-name <name>`    | Schemas filename (default: `schemas.ts`)                |
| `--schemas-responses`      | With `--schemas`, also cover success responses          |
| `--run <script\|cmd>`      | npm script or shell command after generation            |

If `--input`/`--output`/`--client` are omitted, values from `.fizzyx.yaml` `openapi[0]` are used.

Pass raw values to generated path-parameter arguments. Generated clients percent-encode each
dynamic path segment once; query parameters continue to use the target runtime's query serializer.

Output is 3 files — runtime, types, and tree-shakeable endpoint functions:

```
src/api/
  ├── wx-request.ts   # runtime (configure, setToken, onError, request)
  ├── types.ts        # named interfaces / enums / aliases
  └── api.ts          # tree-shakeable export functions + param types
```

### Validation Schemas

`--schemas standalone` adds one more file holding the rules the OpenAPI document states for
each request — lengths, patterns, value lists, bounds, required fields — so an app can check a
form before it sends anything. Without the flag the output is exactly what it was.

```sh
fizzyx openapi generate -i ./openapi.json -o ./src/api -c fetch --schemas standalone
```

```
src/api/
  ├── http-request.ts
  ├── types.ts
  ├── api.ts
  └── schemas.ts      # one export per schema + the validator they run on
```

Every request function has its schemas under its own name plus a suffix, so nothing has to be
looked up:

| Request function `createPet` in `api.ts` | Export in `schemas.ts`                      |
| ---------------------------------------- | ------------------------------------------- |
| JSON request body                        | `createPetBody`                             |
| Query parameters                         | `createPetQueryParams`                      |
| Path parameters                          | `createPetPathParams`                       |
| Success response                         | `createPetResponse` (`--schemas-responses`) |
| Named component `Pet`                    | `petSchema`                                 |

```ts
import { createPet } from "./api/api";
import { createPetBody, validate } from "./api/schemas";

const result = validate(createPetBody, form);
if (result.issues) {
  // [{ code: "maxLength", path: ["name"], limit: 40, message: "..." },
  //  { code: "required", path: ["owner", "phone"], message: "..." }]
  showErrors(result.issues);
} else {
  await createPet(result.value); // typed as the body type `createPet` takes
}
```

- An issue names the rule in the document's own keyword (`code`), where it failed (`path`) and
  what the document allows (`limit`). Build the text you show from those; `message` is fixed
  English for logs.
- Each schema also implements [Standard Schema](https://standardschema.dev) v1, so form
  libraries that accept one take it directly.
- The file needs no package. Schemas are plain data and each export is marked pure, so a
  bundle carries only the schemas it imports plus a validator of about 2 KB gzipped. It never
  uses `eval` or `new Function`. It is not re-exported from `index.ts`; import it by path.
- Schemas are stricter than the types only where the document is. Values are checked, never
  changed: `default` is not applied and nothing is coerced, so validate query and path values
  in the types the request function takes.

Generation reports what it could not carry over, with the place in the document, and never
drops a rule silently:

- **Formats.** `date`, `date-time`, `time` and `uuid` are checked. Any other format is kept in
  the schema and listed in the output; it starts to be enforced once the app registers a check:
  `registerFormat("currency", (value) => /^[A-Z]{3}$/.test(value))`.
- **Patterns.** Each pattern is compiled during generation. One that does not compile, or that
  uses syntax missing from a supported runtime (lookbehind, inline modifiers), is reported and
  left out. The `u` flag is set only for patterns that need it, and lengths count UTF-16 units,
  the same on Hermes, the mini program runtimes and browsers.
- **Keywords** outside the supported set (`if`/`then`/`else`, `contains`, `dependentRequired`,
  `unevaluatedProperties`, …) are reported; the other rules of that schema still hold.
- **Not covered:** header and cookie parameters, and multipart or other non-JSON bodies.

The same options can live in `.fizzyx.yaml` as `schemas`, `schemasName` and `schemasResponses`.
Why the output is dependency-free, what was measured, and how to add another target:
[`docs/openapi-schemas.md`](./docs/openapi-schemas.md).

### Admin App

Generate a standalone shadcn admin project with a typed fetch client and TanStack Query hooks:

FizzyX follows the current official [shadcn installation and framework templates](https://ui.shadcn.com/docs/installation).

Prerequisites are Bun, Git, and network access to the framework and shadcn registries. pnpm is
only needed for the guarded compatibility fallback.

```sh
fizzyx openapi admin \
  --input ./openapi.json \
  --output ./pet-admin \
  --framework nextjs \
  --create-mode dialog
```

URLs work as input too:

```sh
fizzyx openapi admin -i https://api.example.com/openapi.json -o ./admin --framework tanstack-start
```

Use `--framework tanstack-start` for TanStack Start, or add `--dry-run` to inspect the
scaffold commands without creating files. The current `shadcn@latest init` owns the complete
Next.js or TanStack Start initialization; FizzyX no longer maintains a parallel framework scaffold
or `components.json` bootstrap. It uses Bun and `bunx` by default and only falls back to pnpm for a
known Bun compatibility failure. It never invokes npm or npx.

Forward new non-structural shadcn initializer options without waiting for FizzyX to model them by
repeating `--shadcn-arg`. Each occurrence is one exact argv value:

```sh
fizzyx openapi admin \
  -i ./openapi.json -o ./pet-admin --framework nextjs \
  --shadcn-arg=--rtl \
  --shadcn-arg=--base --shadcn-arg=aria
```

FizzyX owns `--template`, `--name`, `--cwd`, and non-interactive flags, so forwarding them fails
before creating files. Monorepo layout is rejected for now because generated routes target the
project root. A forwarded `--preset` is allowed and becomes the preset recorded by the manifest.

Generated admin projects include:

- shadcn components installed with `shadcn add --all`
- a Base UI Mira admin preset with persistent system/light/dark themes and a header toggle
- declarative TanStack Table list pages whose search, typed filters, pagination, and sorting come
  only from query capabilities declared by the list operation
- operation-level Zod v4 schemas rendered by AutoForm's TanStack Form adapter and editable shadcn
  source components, including enum selects, booleans, dates, numbers, arrays, and nested objects
- consistent `page` or `dialog` create/edit presentation with generated validation messages
- detail routes, reusable inline delete confirmation, and a typed fetch + TanStack Query client
- OXC `fmt`, `lint`, `lint:fix`, and `check` scripts, run automatically after first generation
- optional server-cookie authentication with a login page, server guard, logout, and same-origin BFF
- `.fizzyx/admin-manifest.json` regeneration safety that preserves user-edited generated files
- `.fizzyx/admin-ui.yaml`, a validated seed-once UI overlay for labels, sidebar grouping/order,
  controlled icons, surfaces, and ordered field subsets
- project-local AI skills for auth discovery and conflict-safe generated-project development

The command works without `.fizzyx.yaml` when all three flags are provided. Teams may keep defaults
in the optional project config; explicit flags fill or override those values:

```yaml
openapi:
  admin:
    input: ./openapi.yaml
    output: ./apps/admin
    framework: nextjs
    preset: b1tNoIJIf # optional shadcn preset override
    create_mode: page # create and edit both use page or dialog presentation
```

On first generation, the precedence is `--preset`/`--create-mode`, then `openapi.admin` project
defaults, then the FizzyX defaults (`b1tNoIJIf` and `page`). Presets customize the shadcn style,
colors, font, radius, charts, and menu treatment; the generated theme provider always keeps light
and dark mode available. Regeneration may safely switch `create_mode`; create and edit switch
together so one resource does not mix interaction patterns. It preserves the recorded
preset and rejects replacing it in place because shadcn component files may contain user changes;
use a new output or review an explicit `shadcn apply` diff instead.

Authentication is never enabled from endpoint names alone. Without an explicit contract, FizzyX
reports ranked login/logout/me/refresh candidates and tells the user what must be confirmed. Put the
durable API semantics in the OpenAPI document (preferred):

```yaml
x-fizzyx-admin:
  auth:
    mode: server-cookie
    loginOperationId: authLogin
    logoutOperationId: authLogout
    meOperationId: usersMe
    usernameField: email # optional when inferable from the login request schema
    passwordField: password # optional when inferable
    accessTokenPath: data.access_token
    refreshTokenPath: data.refresh_token
    routes:
      login: /login
      afterLogin: /users
```

For a remote or immutable spec, the equivalent optional `.fizzyx.yaml` override uses snake-case keys
under `openapi.admin.auth` (`login_operation_id`, `access_token_path`, and so on). An OpenAPI
`x-fizzyx-admin.auth` block takes precedence when both exist. Server-cookie mode uses the server-only
`API_BASE_URL`; tokens stay in HttpOnly, Secure-in-production, SameSite cookies and browser API calls
go through `/api/admin`. If auth is not configured, the existing public
`NEXT_PUBLIC_API_BASE_URL`/`VITE_API_BASE_URL` hook remains available.

The project-specific generated structure is below. Current shadcn Next.js templates place these
directories at the project root; TanStack Start places them under `src/`:

```text
[src/]
  components/admin/       # shell, DataTable, DynamicForm, query provider
  lib/api/generated/      # fetch runtime, types, endpoints, query hooks
  lib/api/admin-api.ts    # environment and runtime API configuration
  app/(admin)/            # Next.js root routes (Next.js target; no src/ prefix)
  routes/_admin/          # src/ file routes (TanStack Start target)
.fizzyx/admin-manifest.json
.fizzyx/admin-ui.yaml         # user/agent-owned presentation overlay
.agents/skills/             # generated-project development and auth discovery guidance
```

The output directory must be empty on the first run. Re-run the same command to update
unchanged generated files; local edits are reported and preserved as conflicts. Files listed in the
manifest are generator-owned. Prefer new wrapper/adapter/route files for durable customization; edit
the OpenAPI or auth configuration and regenerate for contract changes.

For presentation customization, edit `.fizzyx/admin-ui.yaml` directly or let an AI coding agent do
so. The overlay accepts only validated presentation fields and controlled icon names; it cannot add
API operations, imports, packages, URLs, or commands. Explicit `x-fizzyx-admin` metadata takes
precedence, then the overlay, then inferred defaults. Preview and apply changes with:

```sh
fizzyx openapi admin sync --plan
fizzyx openapi admin sync --apply
```

The plan reports semantic navigation/resource changes. The JSON manifest is machine-owned and must
not be edited by people or agents; applied OpenAPI and overlay fingerprints advance only after
conflict and quality checks pass. Existing projects with an older manifest remain syncable and are
not re-initialized.

Resource inference intentionally targets tagged, conventional collection/member CRUD paths.
Unmapped operations remain callable through the generated client and are reported as diagnostics.
List parameter inference recognizes common page/offset/limit/search/sort names; custom envelopes,
ambiguous authorization contracts, relationships, file inputs, and router-only TanStack projects are
not inferred. `upstream-cookie` is parsed but remains disabled until an application-specific cookie
rewrite policy is supplied; `server-cookie` is the safe generated default.

For a complete local login + protected CRUD walkthrough, use
[`examples/openapi-admin-auth`](./examples/openapi-admin-auth/README.md). It includes an OpenAPI
document, a localhost-only Bun mock API, fixed demo credentials, and commands for both frameworks.

### Generated Runtime API

```ts
import { configure, setToken, onError, initToken } from "./api";

// Setup at app startup
configure({ baseUrl: "https://api.example.com", storageKey: "myapp_token" });

// Or with custom logger + hooks
configure({
  baseUrl: "https://api.example.com",
  storageKey: "tb_token",
  logger: { error: myReporter, warn: () => {}, info: () => {}, debug: () => {} },
  hooks: [
    { onError: (ctx) => wx.showToast({ title: ctx.message }) },
    { onSuccess: (ctx) => reportAnalytics(ctx) },
  ],
});

// Token auto-loads from storage. Explicit load if needed:
await initToken();

// Token persists to storage on set
setToken("jwt...");
setToken(null); // logout, clears storage
```

**Logger vs Hooks:**

- `Logger` controls **output** (console, file, sentry). Default: `console.error/warn/info/debug` with `[fizzyx]` prefix.
- `RequestHook` fires **business callbacks** at lifecycle points (`onRequest`, `onSuccess`, `onError`). Use for toast, analytics, loading state.

Applications that already own an isolated session can supply a JSON `transport` instead of
using the generated native request and token storage:

```ts
configure({
  transport: (method, path, options) => session.request(method, path, options),
  responseExtractor: (value) => value,
});
```

The transport receives the generated endpoint path, query, body and headers. It owns
origin validation, authentication, logging, lifecycle hooks and errors. Transport failures
are preserved rather than converted into generated native-request errors. The response
extractor still runs on successful results; choose the identity extractor for APIs without
an envelope. Upload and download retain their separate native implementations.

### Generated Endpoint API

Each endpoint is a standalone export function with typed params:

```ts
import { listPets, createPet, ListPetsQueryParams } from "./api";

// GET with query params
const pets = await listPets({ query: { limit: 10, status: "available" } });

// POST with body
const pet = await createPet({ name: "Fluffy" });

// POST without requestBody (no data param generated)
const result = await someAction();
```

- No `createApi()` wrapper — tree-shakeable by default
- Each function exports its param types (`ListPetsQueryParams`, `CreatePetPathParams`)
- JSDoc comments from OpenAPI `description`/`summary` on endpoints and params

### List Generators

```sh
fizzyx openapi list
```

![OpenAPI generation workflow](./docs/images/openapi-workflow.webp)

### Initialize OpenAPI config

```sh
fizzyx openapi init
```

### Config (`.fizzyx.yaml`)

```yaml
openapi:
  - input: ./openapi.json
    output: ./src/api
    client: wx
    api_name: sdk.ts
    types_name: types.ts
    runtime_name: wx-request.ts
    run: check
```

## Config File (`.fizzyx.yaml`)

Minimal OSS-only config:

```yaml
oss:
  dev:
    endpoint: https://oss-cn-beijing.aliyuncs.com
    region: cn-beijing
    bucket: my-bucket
  sync:
    local_dir: ./public
    remote_prefix: assets
    concurrency: 10
```

If your endpoint already contains the bucket in the hostname, `bucket` can be omitted:

```yaml
oss:
  dev:
    endpoint: https://my-bucket.oss-cn-beijing.aliyuncs.com
    region: cn-beijing
  sync:
    local_dir: ./public
```

## Credential Resolution

Credentials are resolved in this priority order:

1. OS keychain (`Bun.secrets` — set via `fizzyx oss setup`)
2. Environment variables: `OSS_<ENV>_ACCESS_KEY_ID` / `OSS_<ENV>_SECRET_ACCESS_KEY`
3. `.fizzyx.yaml` `access_key_id` / `secret_access_key` fields (legacy, discouraged)

Credentials stored as `default` (without `--env`) are used as a fallback for all environments when no env-specific key is found. This means you only need to run `fizzyx oss setup` once — dev, prod, and any other env will reuse the same keys.

## License

MIT, © 2026 Puffin Studio. See [`LICENSE`](LICENSE).

Some bundled skills are derived from [mattpocock/skills](https://github.com/mattpocock/skills)
(MIT, © 2026 Matt Pocock), rewritten in this project's voice and re-pointed at
`fizzyx` commands. They are listed file by file, with the upstream licence text,
in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) — which also flags three
skills whose origin is not established.
