import { Console, Effect } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";
import { addStep, removeStep, renameStep } from "../../use-cases/flow-service";
import { runWithFlowRuntimeEnv } from "../flow-workflow";
import { flowJson } from "../flow-json";

const card = Argument.integer("card").pipe(
  Argument.withDescription("Card number"),
  Argument.withMetavar("CARD"),
);
const index = Argument.integer("index").pipe(
  Argument.withDescription("1-based step position, as listed by `flow show`"),
  Argument.withMetavar("N"),
);
const text = Argument.string("text").pipe(
  Argument.withDescription("Step text"),
  Argument.withMetavar("TEXT"),
);
const json = Flag.boolean("json").pipe(Flag.withDescription("Print the result as JSON"));

const report = (result: { number: number }, message: string, asJson: boolean) =>
  Console.log(
    asJson
      ? flowJson(result, message, [
          {
            action: "show",
            cmd: `fizzyx flow show ${result.number}`,
            description: "View the card and its steps",
          },
        ])
      : message,
  );

const addCmd = Command.make(
  "add",
  { card, text, json },
  (config): Effect.Effect<void, any, any> =>
    Effect.gen(function* () {
      const result = yield* runWithFlowRuntimeEnv("Adding step...", (env) =>
        addStep(env, config.card, config.text),
      );
      yield* report(
        result,
        `Added step #${result.index} on card #${result.number}: ${result.content}`,
        config.json,
      );
    }),
).pipe(Command.withDescription("Add a step at the end of a card's step list"));

const removeCmd = Command.make(
  "remove",
  { card, index, json },
  (config): Effect.Effect<void, any, any> =>
    Effect.gen(function* () {
      const result = yield* runWithFlowRuntimeEnv("Removing step...", (env) =>
        removeStep(env, config.card, config.index),
      );
      yield* report(
        result,
        `Removed step #${result.index} from card #${result.number}: ${result.content}`,
        config.json,
      );
    }),
).pipe(Command.withDescription("Remove a step by its 1-based position"));

const renameCmd = Command.make(
  "rename",
  { card, index, text, json },
  (config): Effect.Effect<void, any, any> =>
    Effect.gen(function* () {
      const result = yield* runWithFlowRuntimeEnv("Renaming step...", (env) =>
        renameStep(env, config.card, config.index, config.text),
      );
      yield* report(
        result,
        `Renamed step #${result.index} on card #${result.number}: ${result.content}`,
        config.json,
      );
    }),
).pipe(Command.withDescription("Change a step's text by its 1-based position; its tick is kept"));

export const flowStepCmd = Command.make("step").pipe(
  Command.withDescription(
    "Add, remove or rename one step without touching the card description (tick with `flow show --check`)",
  ),
  Command.withSubcommands([addCmd, removeCmd, renameCmd]),
);
