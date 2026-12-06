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
