import { Effect } from "effect";
import { ValidationError } from "../domain/errors";
import type { BoardCache, Step } from "../domain/models";
import type { Env, InitializedEnv } from "./flow-env";
import { planStepsFromDescription } from "./flow-card-content";
import { buildBoardUsers } from "./flow-user-resolution";

const completePendingStepsForCard = (
  env: InitializedEnv,
  number: number,
  card: { steps?: ReadonlyArray<Step> },
) =>
  Effect.gen(function* () {
    const pending = (card.steps || []).filter((step) => !step.completed);
    const missingIds = pending.filter((step) => !step.id);
    if (missingIds.length > 0) {
      const steps = missingIds.map((step) => `- ${step.content || "(no content)"}`).join("\n");
      return yield* new ValidationError({
        message: `Cannot complete steps for #${number}: missing step id for:\n${steps}`,
      });
    }

    const toComplete = pending.filter(
      (step): step is Step & { id: string } => typeof step.id === "string",
    );
    yield* Effect.forEach(toComplete, (step) =>
      env.api.updateStep(number, step.id, {
        completed: true,
      }),
    );

    return {
      updatedCount: toComplete.length,
      contents: toComplete.map((step) => step.content),
    };
  });

export const completeSteps = (
  env: InitializedEnv,
  number: number,
  card?: { steps?: ReadonlyArray<Step> },
) =>
  Effect.gen(function* () {
    const sourceCard = card || (yield* env.api.showCard(number));
    const completedSteps = yield* completePendingStepsForCard(env, number, sourceCard);
    yield* syncBoard(env);
    return { number, ...completedSteps };
  });

const syncBoard = (env: InitializedEnv) =>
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

export const stepsFromDescription = (env: InitializedEnv, number: number) =>
  Effect.gen(function* () {
    const card = yield* env.api.showCard(number);
    const steps = planStepsFromDescription(card);
    yield* Effect.forEach(steps, (step) =>
      env.api.createStep(number, step.content, step.completed),
    );
    return steps;
  });

const requireStepText = (text: string) => {
  const content = text.trim();
  return content
    ? Effect.succeed(content)
    : Effect.fail(new ValidationError({ message: "Step text is required" }));
};

const stepAt = (env: Env, number: number, index: number) =>
  Effect.gen(function* () {
    const steps = (yield* env.api.showCard(number)).steps ?? [];
    const step = steps[index - 1];
    if (!Number.isInteger(index) || !step) {
      return yield* new ValidationError({
        message: `Step #${index} is out of range. Card #${number} has ${steps.length} step(s).`,
      });
    }
    if (!step.id) {
      return yield* new ValidationError({
        message: `Step #${index} has no id and cannot be changed remotely.`,
      });
    }
    return { steps, step: { ...step, id: step.id } };
  });

// These touch only the card's step list. The description, with its attachments, is
// never read back or rewritten, which is what makes them safe for a one-step change.

/** Appends an open step to a card. */
export const addStep = (env: Env, number: number, text: string) =>
  Effect.gen(function* () {
    const content = yield* requireStepText(text);
    const existing = (yield* env.api.showCard(number)).steps ?? [];
    yield* env.api.createStep(number, content, false);
    return { number, index: existing.length + 1, content };
  });

/** Deletes the step at a 1-based position. */
export const removeStep = (env: Env, number: number, index: number) =>
  Effect.gen(function* () {
    const { step } = yield* stepAt(env, number, index);
    yield* env.api.deleteStep(number, step.id);
    return { number, index, content: step.content };
  });

/** Rewords the step at a 1-based position; its tick is left as it is. */
export const renameStep = (env: Env, number: number, index: number, text: string) =>
  Effect.gen(function* () {
    const content = yield* requireStepText(text);
    const { step } = yield* stepAt(env, number, index);
    if (step.content !== content) yield* env.api.updateStep(number, step.id, { content });
    return { number, index, content, previous: step.content };
  });
