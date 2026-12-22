import { ValidationError } from "../domain/errors";

/**
 * A Fizzy attachment (image, file, mention) lives in rich text as an
 * `<action-text-attachment sgid="…">` element. In Markdown the CLI writes it as one
 * reference, `![caption](fizzy-attachment:<sgid>)` for images and
 * `[name](fizzy-attachment:<sgid>)` for everything else, and turns that reference back
 * into the same element on write. A file's reference also says how large it is, and its
 * real name when a caption hides it, as a link title that is ignored on write:
 * `[name](fizzy-attachment:<sgid> (88 KB))`. The scheme keeps it apart from a local path (which
 * means "upload this file") and from a web URL.
 */
export const ATTACHMENT_SCHEME = "fizzy-attachment:";

export interface Attachment {
  /** Identifies the attached record; absent on a remote image, which has only a `url`. */
  sgid?: string;
  contentType?: string;
  filename?: string;
  /** Size in bytes. */
  filesize?: number;
  caption?: string;
  /** The opening tag exactly as stored. */
  openTag: string;
  /** The link text or alt text this attachment is given in Markdown. */
  text: string;
}

const MIME_TYPE = /^[\w.+-]+\/[\w.+-]+$/;
const ELEMENT = /<action-text-attachment\b[^>]*>(?:[\s\S]*?<\/action-text-attachment>)?/gi;
const OPEN_TAG = /^<action-text-attachment\b[^>]*>/i;
// A signed global id is base64 (standard or URL-safe) plus a `--` signature.
const SGID = /^[A-Za-z0-9+/_=-]+$/;

const decodeEntities = (value: string): string =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

export const escapeAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const attribute = (tag: string, name: string): string | undefined => {
  const value = tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
  return value === undefined ? undefined : decodeEntities(value);
};

/** The visible text of an HTML fragment. */
export const htmlText = (html: string): string =>
  decodeEntities(html.replace(/<[^>]*>/g, "")).trim();

/**
 * Remote plain text as Markdown that stays text. Cards and comments are written by other
 * people, and a draft made from one is written back with the reader's file access: text
 * such as `![x](private.png)` or `<img src="private.png">` must not come alive in it.
 * Only what can start a link, image, link definition, tag or code fence is escaped, so
 * ordinary text reads as it was written.
 */
export const escapeRemoteText = (text: string): string =>
  text
    .replace(/&(?=#?\w+;)/g, "&amp;")
    .replace(/<(?=[a-z/!?])/gi, "&lt;")
    .replace(/\](?=[(:])/g, "]\\")
    .replace(/`{3,}|~{3,}/g, (run) => run.replace(/./g, "\\$&"));

const isImage = (attachment: Pick<Attachment, "contentType">): boolean =>
  /^image\//i.test(attachment.contentType ?? "");

const parseAttachment = (element: string): Attachment => {
  const openTag = element.match(OPEN_TAG)![0];
  const contentType = attribute(openTag, "content-type");
  const sgid = attribute(openTag, "sgid");
  const filename = attribute(openTag, "filename");
  const caption = attribute(openTag, "caption");
  const inner = decodeEntities(
    element
      .slice(openTag.length)
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  // An image shows its caption only. Anything else needs a visible name: its caption,
  // its file name, or what it renders as (a mention renders as the person's name).
  const text = isImage({ contentType })
    ? (caption ?? "")
    : caption || filename || inner || "attachment";
  return {
    // One that is not shaped like an id cannot be printed as a reference, or read back.
    sgid: sgid && SGID.test(sgid) ? sgid : undefined,
    contentType,
    filename,
    filesize: Number(attribute(openTag, "filesize")) || undefined,
    caption,
    openTag,
    text,
  };
};

/** Every attachment in rich-text HTML, in document order. */
export const parseAttachments = (html: string): Attachment[] =>
  (html.match(ELEMENT) ?? []).map(parseAttachment);

export const hasAttachments = (html: string): boolean => /<action-text-attachment\b/i.test(html);

// Markdown is printed with runs of spaces collapsed, so names are compared that way too.
const collapseSpaces = (value: string): string => value.replace(/\s+/g, " ").trim();

// `&` and `<` are written as entities, not backslash escapes: comment bodies are
// HTML-escaped before Markdown sees them, which would turn `\&` into a literal `&amp;`.
const escapeMarkdownText = (value: string): string =>
  collapseSpaces(value)
    .replace(/[\\[\]*_`~]/g, (char) => `\\${char}`)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;");

// A remote image has no record to point at; its URL is the whole of it.
const remoteImageUrl = (attachment: Attachment): string | undefined => {
  const url = attribute(attachment.openTag, "url");
  return url && isImage(attachment) && /^https?:\/\/[^\s()<>\\]+$/.test(url) ? url : undefined;
};

const readableSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const kilobytes = Math.round(bytes / 1024);
  return kilobytes < 1024 ? `${kilobytes} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};

// Written as a `(…)` title because comment bodies escape quotes before Markdown sees
// them, which would break a `"…"` title.
const fileTitle = (attachment: Attachment): string => {
  const { contentType, filename, filesize, text } = attachment;
  if (!filename || isImage(attachment)) return "";
  const details = [
    filename === text ? undefined : escapeMarkdownText(filename).replace(/[()]/g, "\\$&"),
    // The extension says what the file is; without one, the content type has to.
    !filename.includes(".") && MIME_TYPE.test(contentType ?? "") ? contentType : undefined,
    filesize && readableSize(filesize),
  ].filter(Boolean);
  return details.length > 0 ? ` (${details.join(", ")})` : "";
};

const attachmentMarkdown = (attachment: Attachment): string => {
  const text = escapeMarkdownText(attachment.text);
  if (attachment.sgid) {
    return `${isImage(attachment) ? "!" : ""}[${text}](${ATTACHMENT_SCHEME}${attachment.sgid}${fileTitle(attachment)})`;
  }
  const url = remoteImageUrl(attachment);
  return url ? `![${text}](${url})` : text;
};

/**
 * Swaps each attachment element for an opaque token so text conversion cannot mangle
 * it, and returns how to put the Markdown references back afterwards.
 */
export const maskAttachments = (
  html: string,
): { html: string; restore: (text: string) => string } => {
  const references: string[] = [];
  // Unguessable, so remote text cannot hold a token of its own.
  const mark = crypto.randomUUID();
  const masked = html.replace(ELEMENT, (element) => {
    references.push(attachmentMarkdown(parseAttachment(element)));
    return `\n${mark}:${references.length - 1};\n`;
  });
  return {
    html: masked,
    restore: (text) =>
      text.replace(
        new RegExp(`[ \\t]*${mark}:(\\d+);[ \\t]*`, "g"),
        (_, index: string) => references[Number(index)]!,
      ),
  };
};

const describe = (attachment: Attachment): string => {
  const name = attachment.caption || attachment.text;
  if (attachment.filename && attachment.filename !== name) {
    return name ? `${name} (${attachment.filename})` : attachment.filename;
  }
  return name || attachment.filename || "attachment";
};

const withCaption = (openTag: string, caption: string): string => {
  const bare = openTag.replace(/\scaption="[^"]*"/, "");
  return caption ? bare.replace(/\s*\/?>$/, ` caption="${escapeAttribute(caption)}">`) : bare;
};

const REFERENCE_IMG = /<img\b[^>]*>/gi;
const REFERENCE_LINK = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;

export interface ResolveOptions {
  /**
   * The rich text being replaced. When given, a reference must name one of its
   * attachments (anything else is a mistyped or cut-off id), and the stored element
   * comes back attribute for attribute.
   */
  existingHtml?: string;
  /** What is being edited, for messages: `card #12`. */
  subject?: string;
  /** Let the edit remove attachments that `existingHtml` has. */
  dropAttachments?: boolean;
}

export const DROP_ATTACHMENTS_FLAG = "--drop-attachments";

/**
 * Turns `fizzy-attachment:` references in rendered Markdown HTML back into attachment
 * elements, and refuses an edit that would silently lose an attachment.
 */
export const resolveAttachmentReferences = (html: string, options: ResolveOptions = {}): string => {
  const existing =
    options.existingHtml === undefined ? undefined : parseAttachments(options.existingHtml);
  const bySgid = new Map<string, Attachment>();
  // A remote image has no sgid; it is printed as `![caption](url)` and recognised by
  // that URL on the way back.
  const byUrl = new Map<string, Attachment>();
  for (const attachment of existing ?? []) {
    const url = attachment.sgid ? undefined : remoteImageUrl(attachment);
    if (attachment.sgid && !bySgid.has(attachment.sgid)) bySgid.set(attachment.sgid, attachment);
    if (url && !byUrl.has(url)) byUrl.set(url, attachment);
  }
  const subject = options.subject ?? "the remote text";
  const problems: string[] = [];
  const used = new Set<Attachment>();

  // Text left as the CLI printed it means "unchanged", so a file name shown in place of
  // a missing caption is not written back as a caption.
  const stored = (known: Attachment, text: string | undefined): string => {
    used.add(known);
    const unchanged = text === undefined || collapseSpaces(text) === collapseSpaces(known.text);
    return `${unchanged ? known.openTag : withCaption(known.openTag, text)}</action-text-attachment>`;
  };

  const element = (target: string, text: string | undefined): string => {
    const sgid = target.slice(ATTACHMENT_SCHEME.length);
    if (!SGID.test(sgid)) {
      problems.push(`malformed attachment reference: ${target || "(empty)"}`);
      return "";
    }
    const known = bySgid.get(sgid);
    if (existing && !known) {
      problems.push(
        `unknown attachment reference (not an attachment of ${subject}; was the id cut short?): ${target}`,
      );
      return "";
    }
    if (known) return stored(known, text);
    // Nothing to copy from: Fizzy fills in type, name and size from the record itself.
    return `<action-text-attachment sgid="${escapeAttribute(sgid)}"${text ? ` caption="${escapeAttribute(text)}"` : ""}></action-text-attachment>`;
  };

  const resolved = html
    .replace(REFERENCE_IMG, (tag) => {
      const src = attribute(tag, "src");
      const alt = attribute(tag, "alt") ?? "";
      if (src?.startsWith(ATTACHMENT_SCHEME)) return element(src, alt);
      const remote = src ? byUrl.get(src) : undefined;
      return remote ? stored(remote, alt) : tag;
    })
    .replace(REFERENCE_LINK, (whole, inner: string) => {
      const href = attribute(whole.slice(0, whole.indexOf(">") + 1), "href");
      if (!href?.startsWith(ATTACHMENT_SCHEME)) return whole;
      const text = htmlText(inner);
      // `<fizzy-attachment:…>` autolinks carry the reference itself as their text.
      return element(href, text === href ? undefined : text);
    });

  // A reference that Markdown did not parse as a link (a space in the id, a missing
  // bracket) is still text here. Writing it would lose the attachment it stood for.
  let codeDepth = 0;
  for (const part of resolved.split(/(<[^>]*>)/)) {
    const tag = part.match(/^<(\/?)(code|pre)\b/i);
    if (tag) codeDepth += tag[1] ? -1 : 1;
    if (part.startsWith("<") || codeDepth > 0 || !part.includes(ATTACHMENT_SCHEME)) continue;
    const line = part.split("\n").find((text) => text.includes(ATTACHMENT_SCHEME))!;
    problems.push(`malformed attachment reference: ${line.trim().slice(0, 120)}`);
  }

  if (problems.length > 0) {
    throw new ValidationError({
      message: `${problems.join("\n")}\nAn attachment is written as ![caption](${ATTACHMENT_SCHEME}<id>) or [name](${ATTACHMENT_SCHEME}<id>), copied whole from \`fizzyx flow show\` or \`fizzyx flow edit <card> --draft\`. Nothing was changed.`,
    });
  }

  // An attachment with neither an sgid nor an image URL cannot be referenced at all, so
  // it always counts as dropped: the edit needs the flag, and says what it would lose.
  const dropped = (existing ?? []).filter((attachment) => {
    const first = attachment.sgid
      ? bySgid.get(attachment.sgid)
      : byUrl.get(remoteImageUrl(attachment) ?? "");
    // A repeat of an attachment already listed is reported once, through the first.
    return first === undefined || (first === attachment && !used.has(first));
  });
  if (dropped.length > 0 && !options.dropAttachments) {
    throw new ValidationError({
      message: [
        `This edit would remove ${dropped.length} attachment${dropped.length === 1 ? "" : "s"} from ${subject}:`,
        ...dropped.map((attachment) => `  - ${describe(attachment)}`),
        `Keep their reference lines (${ATTACHMENT_SCHEME}… links, as printed by \`fizzyx flow show\` and \`fizzyx flow edit <card> --draft\`), or pass ${DROP_ATTACHMENTS_FLAG} to remove them on purpose. Nothing was changed.`,
      ].join("\n"),
    });
  }

  return resolved;
};

/** Fizzy stores attachments as blocks; a paragraph holding only attachments is unwrapped. */
export const unwrapAttachmentParagraphs = (html: string): string =>
  html.replace(
    /<p>((?:\s*<action-text-attachment\b[^>]*><\/action-text-attachment>)+)\s*<\/p>/g,
    (_, attachments: string) => attachments.trim(),
  );
