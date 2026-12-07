---
"@puffinstudio/fizzyx": minor
---

Card edits no longer lose attachments.

- `flow show`, `flow show --json` and `flow edit --draft` print each image or file already on a card as a `fizzy-attachment:` reference (`![caption](fizzy-attachment:<id>)`, `[name](fizzy-attachment:<id>)`), and `flow edit --desc`, `flow create --desc` and `flow comment` turn the reference back into the same attachment without uploading it again. Code blocks come back as fenced blocks.
- `flow edit --desc` and `flow comment --edit` refuse an edit that would remove attachments, list them, and change nothing; `--drop-attachments` removes them on purpose. A cut-off or unknown reference fails the edit instead of being written as text.
- New `flow step add <card> "<text>"`, `flow step rename <card> <n> "<text>"` and `flow step remove <card> <n>` change one step without rewriting the description.
- `flow edit --desc` matches steps by text instead of position, so removing or inserting a step no longer moves ticks onto other steps; a matched step keeps its tick.
- With `--json`, flow commands print no progress line at all, so `2>&1 | jq` parses.
- `flow repair` leaves a description that holds attachments untouched instead of rebuilding it without them.
- `flow edit --desc` no longer discards a description that starts with a paragraph instead of a heading (the text right after `## Tags` in an edit draft was read as tags).
- The planner refuses to set a deadline on a card whose description holds attachments, because that rewrite would remove them.

Behaviour changes to be aware of:

- `flow show --json` `description` is now the Markdown rendered from the card's rich text (what `flow edit --desc` accepts back), not Fizzy's plain-text field; a comment's `plain_text` is that Markdown when the comment holds attachments. `--full` still returns the fields as Fizzy sends them.
- `flow edit --desc` cannot untick a step any more (a draft showing a ticked step as open leaves it ticked); use `flow show <card> --uncheck <n>`.
- `flow comment --edit` reads the comment first and fails for a comment id that is not on the card.
- An HTML entity typed in a comment (`&amp;`, `&lt;`) is shown as its character instead of literally.
