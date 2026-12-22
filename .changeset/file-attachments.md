---
"@puffinstudio/fizzyx": minor
---

Cards and comments take files, not only images.

- `flow comment --attach <file>` accepts `pdf`, `doc`, `docx`, `xls`, `xlsx`, `ppt`, `pptx`, `wps`, `et`, `dps`, `csv`, `txt`, `md` and `zip` besides images.
- In a card description or comment body, a link to a local file of one of these types, `[name](./spec.docx)`, uploads it as an attachment. **Such a relative link used to be posted as a plain link**; it is now uploaded, and a missing file fails the command. Web links, other file types and paths with an anchor (`guide.md#setup`) stay links.
- Linked files follow the same rules as images: inside the Markdown file's directory unless `--allow-image-paths-outside` is passed, at most 20 MB, all checked before anything is uploaded.
- `flow show` and `flow edit --draft` print a file's size, and its real name when a caption hides it, after the `fizzy-attachment:` id. The reference still writes back as the same attachment.
