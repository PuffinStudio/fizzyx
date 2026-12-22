import { Effect } from "effect";
import { AuthError, ValidationError } from "../domain/errors";
import type { BoardCache, Card, ProjectConfig } from "../domain/models";
import type { SetupProjectConfigInput } from "../ports/config-repository";
import { ConfigRepo, CONFIG_FILE } from "../ports/config-repository";
import { ensureFlowConfig } from "./flow-bootstrap";
import { parseAttachments } from "./attachments";
import { convertDescription, parseTemplateDescription, planStepSync } from "./flow-card-content";
import { buildBoardUsers, resolveAssignableUser, resolveMineUser } from "./flow-user-resolution";
import { makeFlowApiWithAuthRetry } from "./flow-auth";
import {
  buildNoteCommentBody,
  buildPlainCommentBody,
  buildStandardizedCommentBody,
} from "./flow-comment";
import { renderRichText } from "./rich-text";
import {
  makeEnv,
  makeFlowEnv,
  makeFlowRuntimeEnv,
  bootstrapFlowConfig,
  DEFAULT_ACCOUNT,
  DEFAULT_API_URL,
  loadConfigOrDefaults,
} from "./flow-env";
import type { Env, InitializedEnv } from "./flow-env";
import {
  isInProgressColumn,
  isReadyColumn,
  isTodoColumn,
  resolveInProgressColumnId,
  resolveReadyColumnId,
  resolveTodoColumnId,
} from "./flow-workflow";
import { analyzeDoctor, repairDoctor, type DoctorResult } from "./flow-doctor";
import type { PlannerMetadata } from "./planner-metadata";
import { parsePlannerDescription } from "./planner-metadata";
import { normalizePriority } from "./planner-transform";
import { completeSteps } from "./flow-step";
import { transitionCard } from "./flow-card-transition";
export { convertDescription } from "./flow-card-content";
export { resolveUser } from "./flow-user-resolution";
export { authLogin, authLogout, authStatus } from "./flow-auth";
export { addStep, completeSteps, removeStep, renameStep, stepsFromDescription } from "./flow-step";
export { standardizeCard, standardizeBoard } from "./flow-standardize";
export type { StandardizeCardResult } from "./flow-standardize";

export type { Env, InitializedEnv };
export { makeEnv, makeFlowEnv, makeFlowRuntimeEnv, bootstrapFlowConfig };
export { analyzeDoctor, repairDoctor };
export type { DoctorResult };
export { buildNoteCommentBody, buildStandardizedCommentBody };

export const setup = (input: SetupProjectConfigInput) =>
  Effect.gen(function* () {
    const configRepo = yield* ConfigRepo;
    if (!input.board) {
      return yield* new ValidationError({ message: "board is required" });
    }

    const account = input.account || DEFAULT_ACCOUNT;
    const apiUrl = input.apiUrl || DEFAULT_API_URL;
    const defaults: ProjectConfig = {
      apiUrl,
      account,
      board: input.board,
      configPath: `${process.cwd()}/${CONFIG_FILE}`,
      rootDir: process.cwd(),
    };

    const credentials = yield* configRepo.loadCredentials(account).pipe(
      Effect.catch(() =>
        Effect.fail(
          new AuthError({
            message: `No token for account ${account}. Run: fizzyx auth login <token>`,
          }),
        ),
      ),
    );
    const api = makeFlowApiWithAuthRetry({
      configRepo,
      config: defaults,
      initialToken: credentials.token,
    });

    if (input.todoColumn && input.inProgressColumn) {
      return yield* configRepo.setupProjectConfig({
        account,
        board: input.board,
        todoColumn: input.todoColumn,
        inProgressColumn: input.inProgressColumn,
        users: input.users || {},
        apiUrl,
      });
    }

    return yield* ensureFlowConfig({
      configRepo,
      api,
      config: defaults,
      initialUsers: input.users,
    });
  });

export const listBoards = () =>
  Effect.gen(function* () {
    const configRepo = yield* ConfigRepo;
    const config = yield* loadConfigOrDefaults(configRepo);
    const credentials = yield* configRepo.loadCredentials(config.account).pipe(
      Effect.catch(() =>
        Effect.fail(
          new AuthError({
            message: `No token for account ${config.account}. Run: fizzyx auth login <token>`,
          }),
        ),
      ),
    );
    const api = makeFlowApiWithAuthRetry({
      configRepo,
      config,
      initialToken: credentials.token,
    });
    return yield* api.listBoards();
  });

export const initFlow = () =>
  Effect.gen(function* () {
    const env = yield* makeFlowEnv;
    return env.config.flow;
  });

export const syncBoard = (env: Env) =>
  Effect.gen(function* () {
    const [identity, cards, notNow, columns] = yield* Effect.all([
      env.api.identity(),
      env.api.listCards({ all: true }),
      env.api.listCards({ indexedBy: "not_now", all: true }),
      env.api.listColumns(),
    ]);
    const users = buildBoardUsers(env.config, cards);
    const cache: BoardCache = {
      identity,
      cards,
      notNow,
      columns,
      users,
      syncedAt: new Date().toISOString(),
    };
    yield* env.cacheRepo.write(cache);
    return cache;
  });

export const ensureCache = (env: InitializedEnv, fresh: boolean) =>
  Effect.gen(function* () {
    const age = yield* env.cacheRepo.ageSeconds();
    if (fresh || age > env.config.flow.cacheTtlSeconds) {
      return yield* syncBoard(env);
    }
    const cache = yield* env.cacheRepo.read();
    if (cache) return cache;
    return yield* syncBoard(env);
  });

export const mine = (env: InitializedEnv, options: { fresh: boolean; user?: string }) =>
  Effect.gen(function* () {
    const cache = yield* ensureCache(env, options.fresh);
    const { name, userId } = resolveMineUser(env.config, cache, options.user);
    const cards = cache.cards.filter(
      (card) =>
        Boolean(card.column?.name) && card.assignees?.some((assignee) => assignee.id === userId),
    );
    return { name, userId, cards };
  });

export const status = (env: InitializedEnv, options: { fresh: boolean }) =>
  Effect.gen(function* () {
    const cache = yield* ensureCache(env, options.fresh);
    const age = yield* env.cacheRepo.ageSeconds();
    return { cache, age };
  });

export const listFlowCards = (
  env: Env,
  options: { indexedBy?: string; all?: boolean; search?: string },
) => {
  const terms = options.search?.trim().split(/\s+/).filter(Boolean);
  return env.api.listCards({
    indexedBy: options.indexedBy,
    all: options.all,
    terms,
  });
};

export const searchFlowCards = (env: Env, query: string, options?: { allBoards?: boolean }) =>
  Effect.gen(function* () {
    const normalized = query.trim();
    if (!normalized) return yield* new ValidationError({ message: "Search query is required" });
    const cards = yield* env.api.searchCards(normalized);
    if (options?.allBoards || !env.config.board) return cards;
    return cards.filter((card) => card.board?.id === env.config.board);
  });

export interface RichBodyOptions {
  /** Directory images and files resolve against and must stay inside (defaults to cwd). */
  baseDir?: string;
  /** Allow images and files from outside `baseDir`. */
  allowOutside?: boolean;
  /** Files named directly by the user (`--attach`). */
  allowedPaths?: ReadonlyArray<string>;
  /** Let an edit remove attachments the remote text has (`--drop-attachments`). */
  dropAttachments?: boolean;
}

export interface CommentOptions extends RichBodyOptions {
  /** Leave out the standard `note:` prefix. */
  noPrefix?: boolean;
}

/** `existing` is the remote text an edit replaces; a new card or comment has none. */
const richText = (
  env: Env,
  html: string,
  options: RichBodyOptions | undefined,
  existing?: { html: string; subject: string },
) =>
  renderRichText(html, {
    baseDir: options?.baseDir ?? process.cwd(),
    allowOutside: options?.allowOutside,
    allowedPaths: options?.allowedPaths,
    uploadFile: env.api.uploadFile,
    existingHtml: existing?.html,
    subject: existing?.subject,
    dropAttachments: options?.dropAttachments,
  });

export const addComment = (env: Env, number: number, body: string, options?: CommentOptions) =>
  Effect.gen(function* () {
    const normalized = body.trim();
    if (!normalized) return yield* new ValidationError({ message: "Comment body is required" });
    const html = options?.noPrefix
      ? buildPlainCommentBody(normalized)
      : buildNoteCommentBody(normalized);
    yield* env.api.comment(number, yield* richText(env, html, options));
    return { number, body: normalized };
  });

export const editComment = (
  env: Env,
  number: number,
  commentId: string,
  body: string,
  options?: CommentOptions,
) =>
  Effect.gen(function* () {
    const normalizedId = commentId.trim();
    const normalized = body.trim();
    if (!normalizedId) return yield* new ValidationError({ message: "Comment id is required" });
    if (!normalized) return yield* new ValidationError({ message: "Comment body is required" });
    const html = options?.noPrefix
      ? buildPlainCommentBody(normalized)
      : buildStandardizedCommentBody("note", normalized);
    // The stored comment is read first: its attachments are what the new body may refer
    // to, and what it must not lose without being told to.
    const current = (yield* env.api.listComments(number)).find(
      (comment) => comment.id === normalizedId,
    );
    if (!current) {
      return yield* new ValidationError({
        message: `Comment ${normalizedId} was not found on card #${number}. \`fizzyx flow show ${number} --json\` lists comment ids.`,
      });
    }
    const rendered = yield* richText(env, html, options, {
      html: current.body?.html ?? "",
      subject: `comment ${normalizedId} on card #${number}`,
    });
    yield* env.api.updateComment(number, normalizedId, rendered);
    return { number, commentId: normalizedId, body: normalized };
  });

export const show = (env: Env, number: number) =>
  Effect.gen(function* () {
    const card = yield* env.api.showCard(number);
    const comments = yield* env.api
      .listComments(number)
      .pipe(Effect.catch(() => Effect.succeed([])));
    // Return every comment. Truncating here also truncated --json, so a
    // programmatic reader could not distinguish a short history from a clipped
    // one. The human-readable renderer applies its own display limit.
    return { card, comments };
  });

export const move = (env: Env, number: number, columnRef: string) =>
  transitionCard(
    env,
    number,
    { kind: "move", columnRef },
    {
      refreshCache: () => syncBoard(env),
    },
  ).pipe(
    Effect.map((result) => ({
      number: result.number,
      column: result.column!,
      columnId: result.columnId!,
    })),
  );

export const next = (env: InitializedEnv, options: { fresh: boolean }) =>
  Effect.gen(function* () {
    const cache = yield* ensureCache(env, options.fresh);
    const result = (() => {
      const user = resolveMineUser(env.config, cache);
      const cards = cache.cards.filter((card) =>
        card.assignees?.some((assignee) => assignee.id === user.userId),
      );
      return { ...user, cards };
    })();
    const readyColumnId = resolveReadyColumnId(cache.columns, env.config.flow.columns.todo);
    const readyCard = readyColumnId
      ? result.cards.find(
          (item) => item.column?.id === readyColumnId || isReadyColumn(item.column?.name),
        )
      : undefined;
    if (readyCard) {
      return { user: result, card: readyCard };
    }

    const todoColumnId = resolveTodoColumnId(cache.columns, env.config.flow.columns.todo);
    const card = result.cards.find(
      (item) => item.column?.id === todoColumnId || isTodoColumn(item.column?.name),
    );
    return { user: result, card };
  });

export interface WorkStatus {
  name: string;
  inProgress: ReadonlyArray<{
    number: number;
    title: string;
    done: number;
    total: number;
    nextStep?: string;
  }>;
  next?: { number: number; title: string };
}

/**
 * What an agent needs at the start of a session and nothing else: the cards it is working
 * on, the first unfinished step of each, and the card to pick up next.
 */
export const workStatus = (env: InitializedEnv, options: { fresh: boolean; user?: string }) =>
  Effect.gen(function* () {
    const cache = yield* ensureCache(env, options.fresh);
    const { name, userId } = resolveMineUser(env.config, cache, options.user);
    const inProgressId = resolveInProgressColumnId(
      cache.columns,
      env.config.flow.columns.inProgress,
    );
    const active = cache.cards.filter(
      (card) =>
        (card.column?.id === inProgressId || isInProgressColumn(card.column?.name)) &&
        card.assignees?.some((assignee) => assignee.id === userId),
    );
    // The card list is not guaranteed to carry steps; the card itself always does.
    const detailed = yield* Effect.forEach(
      active,
      (card) =>
        card.steps?.length
          ? Effect.succeed(card)
          : env.api.showCard(card.number).pipe(Effect.catch(() => Effect.succeed(card))),
      { concurrency: 5 },
    );
    const upcoming = yield* next(env, { fresh: false });
    const result: WorkStatus = {
      name,
      inProgress: detailed.map((card) => {
        const steps = card.steps ?? [];
        return {
          number: card.number,
          title: card.title,
          done: steps.filter((step) => step.completed).length,
          total: steps.length,
          nextStep: steps.find((step) => !step.completed)?.content,
        };
      }),
      next:
        upcoming.card && !active.some((card) => card.number === upcoming.card?.number)
          ? { number: upcoming.card.number, title: upcoming.card.title }
          : undefined,
    };
    return result;
  });

export interface NextOrStartResult {
  user: {
    name: string;
    userId: string;
  };
  card?: Card;
  started: boolean;
}

export const nextOrStart = (env: InitializedEnv, options: { fresh: boolean; autoStart: boolean }) =>
  Effect.gen(function* () {
    const result = yield* next(env, options);
    if (!options.autoStart || !result.card) {
      return { ...result, started: false };
    }

    const cardNumber = result.card.number;
    yield* start(env, cardNumber);
    const card = yield* env.api.showCard(cardNumber);
    return {
      ...result,
      card,
      started: true,
    };
  });

export const start = (env: InitializedEnv, number: number) =>
  Effect.gen(function* () {
    yield* transitionCard(
      env,
      number,
      { kind: "start" },
      {
        loadFreshCache: () => ensureCache(env, true),
        refreshCache: () => syncBoard(env),
      },
    );
    return number;
  });

export const ready = (env: InitializedEnv, number: number) =>
  Effect.gen(function* () {
    const result = yield* transitionCard(
      env,
      number,
      { kind: "ready" },
      { refreshCache: () => syncBoard(env) },
    );
    return { number: result.number, column: result.column! };
  });

export const review = (env: InitializedEnv, number: number) =>
  Effect.gen(function* () {
    const result = yield* transitionCard(
      env,
      number,
      { kind: "review" },
      { refreshCache: () => syncBoard(env) },
    );
    return { number: result.number, column: result.column! };
  });

export const done = (
  env: InitializedEnv,
  number: number,
  ref?: string,
  options?: { completeSteps?: boolean },
) =>
  Effect.gen(function* () {
    const card = yield* env.api.showCard(number);
    const unfinished = (card.steps || []).filter((step) => !step.completed);
    let completedSteps:
      | {
          updatedCount: number;
          contents: ReadonlyArray<string>;
        }
      | undefined;
    if (unfinished.length > 0 && options?.completeSteps) {
      const result = yield* completeSteps(env, number, card);
      completedSteps = {
        updatedCount: result.updatedCount,
        contents: result.contents,
      };
    } else if (unfinished.length > 0) {
      const formatted = unfinished.map((step) => `- ${step.content || "(no content)"}`).join("\n");
      return yield* new ValidationError({
        message: `Cannot close #${number}: unfinished steps remain\n${formatted}`,
      });
    }

    // The note is free text for the card's history. Closing never depends on it, and never
    // on git: a card is finished when its work is, wherever the caller happens to stand.
    const note = ref?.trim() || undefined;
    yield* transitionCard(
      env,
      number,
      { kind: "close", ref: note },
      { refreshCache: () => syncBoard(env) },
    );
    return {
      number,
      ...(note ? { ref: note } : {}),
      ...(completedSteps ? { completedSteps } : {}),
    };
  });

export const block = (env: InitializedEnv, number: number, reason: string) =>
  Effect.gen(function* () {
    const result = yield* transitionCard(
      env,
      number,
      { kind: "block", reason },
      { refreshCache: () => syncBoard(env) },
    );
    return { number: result.number, reason: result.reason! };
  });

export const unblock = (env: InitializedEnv, number: number, reason: string) =>
  Effect.gen(function* () {
    const result = yield* transitionCard(
      env,
      number,
      { kind: "unblock", reason },
      { refreshCache: () => syncBoard(env) },
    );
    return { number: result.number, reason: result.reason! };
  });

export const reopen = (env: Env, number: number) =>
  Effect.gen(function* () {
    yield* transitionCard(env, number, { kind: "reopen" }, { refreshCache: () => syncBoard(env) });
    return number;
  });

export const untriage = (env: Env, number: number) =>
  Effect.gen(function* () {
    yield* transitionCard(
      env,
      number,
      { kind: "untriage" },
      { refreshCache: () => syncBoard(env) },
    );
    return number;
  });

export const add = (
  env: InitializedEnv,
  input: {
    assignee?: string;
    title?: string;
    description: string;
    suggestedSkills?: ReadonlyArray<string>;
  } & RichBodyOptions,
) =>
  Effect.gen(function* () {
    if (!env.config.board) {
      return yield* new ValidationError({ message: "board is required" });
    }

    const parsed = parseTemplateDescription(input.description);
    const title = input.title?.trim() || parsed.title;
    if (!title) {
      return yield* new ValidationError({
        message:
          "Card title is required: pass it as an argument or start the draft with `# <title>`",
      });
    }
    const metadata = parsePlannerDescription(parsed.cardDescription).metadata;
    const legacySkillSuggestions = parsed.templateTags
      .map((tag) => tag.trim().toLowerCase())
      .filter((tag) => tag.startsWith("skill:"))
      .map((tag) => tag.slice("skill:".length))
      .filter(Boolean);
    if (parsed.templateSteps.length === 0) {
      return yield* new ValidationError({
        message:
          'Card description must come from `fizzyx flow create --draft` and include a `## Steps` task list. Run `fizzyx flow create --draft`, fill the draft, then create with `fizzyx flow create "<title>" --desc <draft-file> [--assign <user>]`.',
      });
    }
    const cardDescription = addSuggestedSkills(
      parsed.cardDescription,
      legacySkillSuggestions.concat(input.suggestedSkills ?? []),
    );
    const tags = draftTags(parsed.templateTags, metadata);
    const assigneeId = input.assignee
      ? resolveAssignableUser(yield* ensureCache(env, false), input.assignee)
      : undefined;
    // Images and files upload before the card exists, so a bad path leaves no half-made card.
    const description = yield* richText(env, convertDescription(cardDescription), input);
    const columns = yield* env.api.listColumns();
    const todoColumnId = resolveTodoColumnId(columns, env.config.flow.columns.todo);
    const card = yield* env.api.createCard({
      title,
      description,
      board: env.config.board,
    });
    yield* env.api.triageCard(card.number, todoColumnId);
    if (assigneeId) {
      yield* env.api.assignCard(card.number, assigneeId);
    }
    yield* Effect.forEach(tags, (tag) => env.api.tagCard(card.number, tag));
    yield* verifyCardColumn(env, card.number, todoColumnId, isTodoColumn, "TODO");
    yield* Effect.forEach(parsed.templateSteps, (step) =>
      env.api.createStep(card.number, step.content, step.completed),
    );
    yield* syncBoard(env);
    return card.number;
  });

export const edit = (
  env: InitializedEnv,
  number: number,
  input: { title?: string; description?: string } & RichBodyOptions,
) =>
  Effect.gen(function* () {
    const title = input.title?.trim();
    if (input.title !== undefined && !title) {
      return yield* new ValidationError({ message: "Card title cannot be empty" });
    }
    if (title === undefined && input.description === undefined) {
      return yield* new ValidationError({
        message: "Provide --title, --desc, or both",
      });
    }

    const parsed =
      input.description === undefined ? undefined : parseTemplateDescription(input.description);
    const card = parsed ? yield* env.api.showCard(number) : undefined;
    // A task card must not lose its checklist to a description that forgot it. A card that
    // never had steps (a document, a note written in the web UI) has no checklist to lose,
    // so its description can be replaced as it is.
    const existingStepCount = card?.steps?.length ?? 0;
    if (parsed && parsed.templateSteps.length === 0 && existingStepCount > 0) {
      return yield* new ValidationError({
        message: `Card #${number} has ${existingStepCount} step(s). Its description must keep a \`## Steps\` task list (see \`fizzyx flow edit ${number} --draft\`), otherwise the checklist would be deleted.`,
      });
    }

    const metadata = parsed ? parsePlannerDescription(parsed.cardDescription).metadata : undefined;
    const legacySkillSuggestions = (parsed?.templateTags ?? [])
      .map((tag) => tag.trim().toLowerCase())
      .filter((tag) => tag.startsWith("skill:"))
      .map((tag) => tag.slice("skill:".length))
      .filter(Boolean);
    const cardDescription = parsed
      ? addSuggestedSkills(parsed.cardDescription, legacySkillSuggestions)
      : undefined;
    const nextTitle = title ?? (parsed?.title !== card?.title ? parsed?.title : undefined);
    const description =
      cardDescription === undefined
        ? undefined
        : yield* richText(env, convertDescription(cardDescription), input, {
            html: card?.descriptionHtml ?? "",
            subject: `card #${number}`,
          });

    yield* env.api.updateCard(number, {
      ...(nextTitle === undefined ? {} : { title: nextTitle }),
      ...(description === undefined ? {} : { description }),
    });

    if (parsed && metadata) {
      // Fizzy's taggings endpoint toggles a tag, so only call it for tags whose state changes.
      // A `## Tags` section is the card's full set of draft-managed tags; tags it cannot
      // express (no `key:value` shape, legacy `skill:`/`api_status:`) are left alone.
      const wanted = draftTags(parsed.templateTags, metadata);
      const present = card?.tags ?? [];
      const presentKeys = new Set(present.map(normalizeTag));
      const toAdd = wanted.filter((tag) => !presentKeys.has(tag));
      const toRemove = parsed.hasTagsSection
        ? present.filter((tag) => isDraftManagedTag(tag) && !wanted.includes(normalizeTag(tag)))
        : [];
      yield* Effect.forEach(toAdd.concat(toRemove), (tag) => env.api.tagCard(number, tag));

      const plan = planStepSync(card?.steps ?? [], parsed.templateSteps);
      yield* Effect.forEach(plan.updates, (update) =>
        env.api.updateStep(number, update.stepId, update.input),
      );
      yield* Effect.forEach(plan.creates, (step) =>
        env.api.createStep(number, step.content, step.completed),
      );
      yield* Effect.forEach(plan.deletes, (stepId) => env.api.deleteStep(number, stepId));
    }
    yield* syncBoard(env);
    return number;
  });

const tagsFromMetadata = (metadata: PlannerMetadata): ReadonlyArray<string> => {
  const tags: string[] = [];
  const priority = normalizePriority(metadata.priority);
  if (priority) tags.push(`priority:${priority}`);
  if (metadata.type) tags.push(`type:${metadata.type.toLowerCase()}`);
  if (metadata.phase) tags.push(`phase:${metadata.phase.toLowerCase()}`);
  for (const dependency of metadata.depends_on) tags.push(`depends_on:${dependency}`);
  for (const blocked of metadata.blocks) tags.push(`blocks:${blocked}`);
  return tags;
};

const normalizeTag = (tag: string): string => tag.trim().toLowerCase();

const isDraftManagedTag = (tag: string): boolean => {
  const normalized = normalizeTag(tag);
  return (
    /^[a-z_]+:[^\s]+$/.test(normalized) &&
    !normalized.startsWith("api_status:") &&
    !normalized.startsWith("skill:")
  );
};

const draftTags = (
  templateTags: ReadonlyArray<string>,
  metadata: PlannerMetadata,
): ReadonlyArray<string> =>
  mergeTags(templateTags.filter(isDraftManagedTag), tagsFromMetadata(metadata));

const mergeTags = (...groups: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<string> =>
  Array.from(
    new Set(
      groups
        .flat()
        .map((tag) => tag.trim().toLowerCase())
        .filter(Boolean),
    ),
  );

const addSuggestedSkills = (description: string, skills: ReadonlyArray<string>): string => {
  const unique = Array.from(
    new Set(skills.map((skill) => skill.trim()).filter((skill) => skill.length > 0)),
  );
  if (unique.length === 0) return description;
  const section = ["", "## Suggested Skills", "", ...unique.map((skill) => `- ${skill}`)].join(
    "\n",
  );
  return `${description.trimEnd()}${section}`;
};

export const repairMarkdownDescription = (env: InitializedEnv, number: number) =>
  Effect.gen(function* () {
    const card = yield* env.api.showCard(number);
    const original = card.descriptionHtml || card.description || "";
    const description = convertDescription(original);
    if (description !== original) {
      const kept = new Set(parseAttachments(description).map((attachment) => attachment.sgid));
      if (parseAttachments(original).some((attachment) => !kept.has(attachment.sgid))) {
        return yield* new ValidationError({
          message: `Card #${number} was left as it is: re-rendering its description would drop attachments.`,
        });
      }
      yield* env.api.updateCardDescription(number, description);
    }
    yield* syncBoard(env);
    return number;
  });

export const assign = (env: InitializedEnv, number: number, users: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    if (users.length === 0)
      return yield* new ValidationError({ message: "At least one user is required" });
    const cache = yield* ensureCache(env, false);
    const userIds = users.map((user) => resolveAssignableUser(cache, user));
    const card =
      cache.cards.find((item) => item.number === number) ?? (yield* env.api.showCard(number));
    const existing = new Set(card.assignees?.map((assignee) => assignee.id) ?? []);
    const toAssign = userIds.filter((userId) => !existing.has(userId));
    yield* Effect.forEach(toAssign, (userId) => env.api.assignCard(number, userId), {
      discard: true,
    });
    yield* syncBoard(env);
    return { number, userIds: toAssign };
  });

const verifyCardColumn = (
  env: InitializedEnv,
  number: number,
  expectedColumnId: string | undefined,
  matchesExpectedName: (name?: string) => boolean,
  label: string,
) =>
  Effect.gen(function* () {
    const card = yield* env.api.showCard(number);
    const column = card.column;
    if (
      column &&
      ((expectedColumnId && column.id === expectedColumnId) || matchesExpectedName(column.name))
    ) {
      return card;
    }

    return yield* new ValidationError({
      message: `Card #${number} is not in ${label}. Fizzy returned no matching workflow column after the move.`,
    });
  });
