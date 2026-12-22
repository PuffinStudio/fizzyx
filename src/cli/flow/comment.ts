import { Console, Effect, Option } from "effect";
import { Argument, Command, Flag } from "effect/unstable/cli";
import { ValidationError } from "../../domain/errors";
import { addComment, editComment } from "../../use-cases/flow-service";
import { attachMarkdown } from "../../use-cases/rich-text";
import { markdownBaseDir, readDescription } from "../flow-input";
import { runWithFlowRuntimeEnv } from "../flow-workflow";
import { flowJson } from "../flow-json";

const handleComment = (config: {
  card: number;
  body: Option.Option<string>;
  bodyFile: Option.Option<string>;
  edit: Option.Option<string>;
  attach: ReadonlyArray<string>;
  noPrefix: boolean;
  allowOutside: boolean;
  dropAttachments: boolean;
  json: boolean;
}): Effect.Effect<void, any, any> =>
  Effect.gen(function* () {
    if (Option.isSome(config.body) === Option.isSome(config.bodyFile)) {
      return yield* new ValidationError({
        message: "Provide exactly one comment body or --body-file <file|->",
      });
    }
    const text = Option.isSome(config.body)
      ? config.body.value
      : yield* readDescription(Option.getOrElse(config.bodyFile, () => ""));
    const body = config.attach.length
      ? `${text.trimEnd()}\n\n${config.attach.map(attachMarkdown).join("\n\n")}`
      : text;
    const options = {
      baseDir: markdownBaseDir(Option.getOrUndefined(config.bodyFile)),
      noPrefix: config.noPrefix,
      allowOutside: config.allowOutside,
      dropAttachments: config.dropAttachments,
      allowedPaths: config.attach,
    };
    const editId = Option.getOrUndefined(config.edit);
    const editing = editId !== undefined;
    const result = yield* runWithFlowRuntimeEnv(
      editing ? "Updating comment..." : "Adding comment...",
      (env) =>
        editing
          ? editComment(env, config.card, editId, body, options)
          : addComment(env, config.card, body, options),
    );
    const message = editing
      ? `updated comment ${editId} on #${result.number}`
      : `commented #${result.number}`;
    yield* Console.log(
      config.json
        ? flowJson(result, message, [
            {
              action: "show",
              cmd: `fizzyx flow show ${result.number}`,
              description: "View the card",
            },
          ])
        : message,
    );
  });

export const flowCommentCmd = Command.make(
  "comment",
  {
    card: Argument.integer("card").pipe(
      Argument.withDescription("Card number"),
      Argument.withMetavar("CARD"),
    ),
    body: Argument.string("body").pipe(Argument.withDescription("Comment text"), Argument.optional),
    bodyFile: Flag.string("body-file").pipe(
      Flag.withDescription(
        "Markdown comment file path ('-' for stdin). ![caption](shot.png) uploads a local image and [name](attach:spec.docx) attaches a local file (paths relative to the Markdown file); ==text==, ==text=={red} and ==text=={text:red} highlight",
      ),
      Flag.optional,
    ),
    edit: Flag.string("edit").pipe(
      Flag.withDescription("Existing comment id to update"),
      Flag.optional,
    ),
    attach: Flag.string("attach").pipe(
      Flag.withDescription(
        "Image or file (PDF, Office, WPS, CSV, text, Markdown, ZIP) to append to the comment (repeatable)",
      ),
      Flag.atLeast(0),
    ),
    noPrefix: Flag.boolean("no-prefix").pipe(
      Flag.withDescription("Post the body as written, without the 'note:' prefix"),
    ),
    allowOutside: Flag.boolean("allow-image-paths-outside").pipe(
      Flag.withDescription(
        "Allow Markdown images and attach: files from outside the Markdown file's directory (or cwd for stdin)",
      ),
    ),
    dropAttachments: Flag.boolean("drop-attachments").pipe(
      Flag.withDescription(
        "Allow the edit to remove attachments (images, files) that the remote text has and the new text does not reference",
      ),
    ),
    json: Flag.boolean("json").pipe(Flag.withDescription("Print the result as JSON")),
  },
  handleComment,
).pipe(
  Command.withDescription(
    "Add or edit a Markdown comment on a card; local images and attach: files upload as attachments",
  ),
);
