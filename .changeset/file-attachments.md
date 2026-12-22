---
"@puffinstudio/fizzyx": minor
---

Cards and comments take files, not only images.

- `flow comment --attach <file>` accepts `pdf`, `doc`, `docx`, `xls`, `xlsx`, `ppt`, `pptx`, `wps`, `et`, `dps`, `csv`, `txt`, `md` and `zip` besides images.
- In a card description or comment body, `[name](attach:./spec.docx)` uploads a local file as an attachment. Links without `attach:` stay links.
- `attach:` files follow the same rules as images: inside the Markdown file's directory unless `--allow-image-paths-outside` is passed, at most 20 MB, all checked before anything is uploaded.
- `flow show` and `flow edit --draft` print a file's size, and its real name when a caption hides it, after the `fizzy-attachment:` id. The reference still writes back as the same attachment.
- Security: text on a card that looks like Markdown or HTML, such as `![x](private.png)`, is escaped in `flow show` and `flow edit --draft`. Writing such a draft back used to upload the local image it named.
