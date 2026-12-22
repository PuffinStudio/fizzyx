import { Effect } from "effect";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { basename, extname, isAbsolute, relative, resolve } from "node:path";
import { ApiError, ValidationError } from "../domain/errors";
import {
  ATTACHMENT_SCHEME,
  attribute,
  escapeAttribute,
  htmlText,
  resolveAttachmentReferences,
  unwrapAttachmentParagraphs,
  type ResolveOptions,
} from "./attachments";

export interface UploadFile {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
}

export interface RichTextOptions extends ResolveOptions {
  /** Directory that relative paths resolve against, and that images and files must stay inside. */
  baseDir: string;
  /** Lets images and files come from anywhere, not just `baseDir` (explicit opt-in). */
  allowOutside?: boolean;
  /** Files the user named directly (e.g. `--attach`), allowed wherever they are. */
  allowedPaths?: ReadonlyArray<string>;
  /** Uploads one image or file and returns the Action Text attachable sgid. */
  uploadFile: (file: UploadFile) => Effect.Effect<string, ApiError>;
}

const OUTSIDE_FLAG = "--allow-image-paths-outside";
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

// Files that a link attaches. The list is what tells `[spec](spec.docx)` (upload it) from
// `[code](src/main.ts)` (a link), and it keeps keys and `.env` files out. The type follows
// the extension, not the bytes: a `.doc` holding RTF or an `.xls` holding HTML is common.
const OOXML = "application/vnd.openxmlformats-officedocument";
const FILE_TYPES: ReadonlyMap<string, string> = new Map([
  [".pdf", "application/pdf"],
  [".doc", "application/msword"],
  [".docx", `${OOXML}.wordprocessingml.document`],
  [".xls", "application/vnd.ms-excel"],
  [".xlsx", `${OOXML}.spreadsheetml.sheet`],
  [".ppt", "application/vnd.ms-powerpoint"],
  [".pptx", `${OOXML}.presentationml.presentation`],
  // The types WPS Office registers for its own formats.
  [".wps", "application/wps-office.wps"],
  [".et", "application/wps-office.et"],
  [".dps", "application/wps-office.dps"],
  [".csv", "text/csv"],
  [".txt", "text/plain"],
  [".md", "text/markdown"],
  [".zip", "application/zip"],
]);

const extension = (path: string): string => extname(path).toLowerCase();

// Fizzy's editor (Lexxy) palette, in the editor's order: colour N is stored as
// var(--highlight-N) / var(--highlight-bg-N), so it follows the light/dark theme
// and stays editable in Fizzy.
const HIGHLIGHT_COLORS = [
  "yellow",
  "orange",
  "red",
  "magenta",
  "purple",
  "blue",
  "green",
  "sand",
  "gray",
];

// `==text==`, optionally followed by `{red}` (background) or `{text:red}` (text colour).
// Not glued to ASCII words or `=`, so code-like `a==b && c==d` stays as written.
const HIGHLIGHT = /(?<![\w=])==(?=\S)([^=]*?\S)==(?:\{([^}\n]*)\}|(?![\w=]))/g;

const highlightStyle = (spec: string | undefined): string | undefined => {
  const match = (spec ?? "yellow")
    .trim()
    .toLowerCase()
    .match(/^(text:)?\s*([a-z]+)$/);
  const index = match ? HIGHLIGHT_COLORS.indexOf(match[2]!) + 1 : 0;
  if (!match || index === 0) return undefined;
  return match[1]
    ? `color:var(--highlight-${index});`
    : `background-color:var(--highlight-bg-${index});`;
};

// Splits rendered HTML into tags and text so highlights only touch text nodes
// outside code, never attribute values (sgids and URLs can contain `==`).
const applyHighlights = (html: string): string => {
  let codeDepth = 0;
  const unknown = new Set<string>();
  const output = html.split(/(<[^>]*>)/).map((part) => {
    const tag = part.match(/^<(\/?)(code|pre)\b/i);
    if (tag) codeDepth += tag[1] ? -1 : 1;
    if (part.startsWith("<") || codeDepth > 0 || !part.includes("==")) return part;
    return part.replace(HIGHLIGHT, (whole, text: string, spec: string | undefined) => {
      const style = highlightStyle(spec);
      if (!style) {
        unknown.add(`{${spec}}`);
        return whole;
      }
      return `<mark style="${style}">${text}</mark>`;
    });
  });
  if (unknown.size > 0) {
    throw new ValidationError({
      message: `Unknown highlight colour ${[...unknown].join(", ")}. Use {<colour>} or {text:<colour>} with one of: ${HIGHLIGHT_COLORS.join(", ")}`,
    });
  }
  return output.join("");
};

const sniffImageType = (bytes: Uint8Array): string | undefined => {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (ascii(0, 4) === "GIF8") return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return undefined;
};

const isRemote = (src: string): boolean => /^(?:https?:|data:)/i.test(src) || src.startsWith("//");

// Any scheme, a protocol-relative URL or an in-page anchor: never a local file.
const isLinkElsewhere = (href: string): boolean => /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(href);

const localPath = (src: string, baseDir: string): string => {
  let decoded = src;
  try {
    decoded = decodeURIComponent(src);
  } catch {
    // keep the literal path; a bad escape is then reported as a missing file
  }
  return isAbsolute(decoded) ? decoded : resolve(baseDir, decoded);
};

const isInside = (root: string, path: string): boolean => {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

const realpathOrUndefined = (path: string) =>
  Effect.promise(() => realpath(path).catch(() => undefined));

// Size check and read go through one handle, so they see the same file. O_NONBLOCK
// keeps a FIFO from hanging the open; the isFile check then rejects it.
const readSmallFile = async (path: string): Promise<Uint8Array | undefined> => {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_UPLOAD_BYTES) return undefined;
    return new Uint8Array(await handle.readFile());
  } finally {
    await handle.close();
  }
};

interface LocalFile {
  path: string;
  /** Written as `![…](…)`; otherwise as a link. */
  image: boolean;
}

const extensionProblem = ({ path, image }: LocalFile): string | undefined => {
  if (image) {
    if (IMAGE_EXTENSIONS.has(extension(path))) return undefined;
    const hint = FILE_TYPES.has(extension(path))
      ? " (attach a file with a link: [name](path), without the !)"
      : "";
    return `not a .png, .jpg, .jpeg, .gif or .webp file: ${path}${hint}`;
  }
  return FILE_TYPES.has(extension(path))
    ? undefined
    : `not an image or a file type that can be attached (${[...FILE_TYPES.keys()].join(", ")}): ${path}`;
};

// Markdown can come from anywhere, so a path in it is a file read on the user's behalf:
// it must be an image or a listed file type, inside the Markdown's directory (symlinks
// resolved) unless the user opted out, and of a sane size — never a stray ~/.ssh key or
// .env.
const readLocalFiles = (sources: ReadonlyArray<LocalFile>, options: RichTextOptions) =>
  Effect.gen(function* () {
    const root = (yield* realpathOrUndefined(options.baseDir)) ?? options.baseDir;
    const allowed = new Set<string>();
    for (const path of options.allowedPaths ?? []) {
      const real = yield* realpathOrUndefined(resolve(path));
      if (real) allowed.add(real);
    }
    const problems: string[] = [];
    const files = new Map<string, UploadFile>();
    for (const source of sources) {
      const { path, image } = source;
      const unsupported = extensionProblem(source);
      if (unsupported) {
        problems.push(unsupported);
        continue;
      }
      const kind = image ? "image" : "file";
      const real = yield* realpathOrUndefined(path);
      if (!real) {
        problems.push(`${kind} not found: ${path}`);
        continue;
      }
      if (!options.allowOutside && !allowed.has(real) && !isInside(root, real)) {
        problems.push(
          `${kind} outside ${root}: ${path} (pass ${OUTSIDE_FLAG} to allow images and files from other directories)`,
        );
        continue;
      }
      // An image is checked by its bytes; a file only has its name, so a link in the
      // Markdown's directory such as notes.txt -> .env is judged by what it points at.
      if (!image && !allowed.has(real) && !FILE_TYPES.has(extension(real))) {
        problems.push(`symlink to a file type that cannot be attached: ${path}`);
        continue;
      }
      const bytes = yield* Effect.promise(() => readSmallFile(real));
      if (!bytes) {
        problems.push(`not a file or larger than 20 MB: ${path}`);
        continue;
      }
      const contentType = image ? sniffImageType(bytes) : FILE_TYPES.get(extension(path));
      if (!contentType) {
        problems.push(`not a PNG, JPEG, GIF or WebP image: ${path}`);
        continue;
      }
      files.set(path, { filename: basename(path), contentType, bytes });
    }
    if (problems.length > 0) {
      return yield* new ValidationError({ message: `${problems.join("\n")}\nNothing was posted.` });
    }
    return files;
  });

const attachmentTag = (sgid: string, file: UploadFile, caption: string): string =>
  `<action-text-attachment sgid="${escapeAttribute(sgid)}" content-type="${file.contentType}" filename="${escapeAttribute(file.filename)}"${caption ? ` caption="${escapeAttribute(caption)}"` : ""}></action-text-attachment>`;

const IMG = /<img\b[^>]*>/g;

const LINK = /<a\b[^>]*>([\s\S]*?)<\/a>/g;

// Uploads every local image, and every file a link points at, and swaps the tag for an
// Action Text attachment. Everything is read and checked before the first upload, so a
// typo fails fast.
const embedLocalFiles = (html: string, options: RichTextOptions) =>
  Effect.gen(function* () {
    const named = new Set((options.allowedPaths ?? []).map((path) => resolve(path)));

    const localImage = (tag: string): string | undefined => {
      const src = attribute(tag, "src");
      return src && !isRemote(src) ? localPath(src, options.baseDir) : undefined;
    };
    // A link is an upload when it names a file type on the list. Any other link stays a
    // link, unless the user named the file with --attach: then it is checked and refused.
    const linkedFile = (link: string, inner: string): string | undefined => {
      const href = attribute(link.slice(0, link.indexOf(">") + 1), "href");
      if (!href || isLinkElsewhere(href)) return undefined;
      // A link around an image shows the image; replacing it would lose that.
      if (/<(?:img|action-text-attachment)\b/i.test(inner)) return undefined;
      const path = localPath(href, options.baseDir);
      return FILE_TYPES.has(extension(path)) || named.has(path) ? path : undefined;
    };

    const sources = new Map<string, LocalFile>();
    const collect = (path: string | undefined, image: boolean) => {
      if (path) sources.set(`${image}:${path}`, { path, image });
    };
    for (const [tag] of html.matchAll(IMG)) collect(localImage(tag), true);
    for (const [link, inner] of html.matchAll(LINK)) collect(linkedFile(link, inner!), false);
    if (sources.size === 0) return html;

    const files = yield* readLocalFiles([...sources.values()], options);
    const sgids = new Map<string, string>();
    for (const [path, file] of files) {
      const sgid = yield* options.uploadFile(file).pipe(
        Effect.mapError(
          (error) =>
            new ApiError({
              message: `Upload failed for ${path}: ${error.message}. Nothing was posted.`,
              status: error.status,
            }),
        ),
      );
      sgids.set(path, sgid);
    }

    return html
      .replace(LINK, (link, inner: string) => {
        const path = linkedFile(link, inner);
        if (!path) return link;
        const file = files.get(path)!;
        const text = htmlText(inner);
        return attachmentTag(sgids.get(path)!, file, text === file.filename ? "" : text);
      })
      .replace(IMG, (tag) => {
        const path = localImage(tag);
        if (!path) return tag;
        return attachmentTag(sgids.get(path)!, files.get(path)!, attribute(tag, "alt") ?? "");
      });
  });

/** Markdown that attaches one local file: an image, or a link for any other file. */
export const attachMarkdown = (path: string): string => {
  // Encoded, so spaces and brackets in a file name survive the Markdown parser.
  const url = resolve(path)
    .split("/")
    .map((part) => encodeURIComponent(part).replace(/\(/g, "%28").replace(/\)/g, "%29"))
    .join("/");
  return `${IMAGE_EXTENSIONS.has(extension(path)) ? "!" : ""}[](${url})`;
};

/**
 * Turns rendered Markdown HTML into what Fizzy stores: attachment references become the
 * attachments they name, `==highlight==` markup is applied, local images and
 * linked files are uploaded.
 * References are checked first, so a refused edit uploads nothing.
 */
export const renderRichText = (
  html: string,
  options: RichTextOptions,
): Effect.Effect<string, ValidationError | ApiError> =>
  Effect.try({
    try: () => applyHighlights(resolveAttachmentReferences(html, options)),
    catch: (error) =>
      error instanceof ValidationError ? error : new ValidationError({ message: String(error) }),
  }).pipe(
    Effect.flatMap((highlighted) => embedLocalFiles(highlighted, options)),
    Effect.map(unwrapAttachmentParagraphs),
  );

// A link to a local file on the list: `](spec.docx)`, `](<my spec.docx>)`.
const FILE_LINK = new RegExp(
  `\\]\\((?!<?(?:[a-z][a-z0-9+.-]*:|//))(?:<[^>\\n]*|\\S*)(?:${[...FILE_TYPES.keys()].map((ext) => `\\${ext}`).join("|")})>?[)\\s]`,
  "i",
);

/** True when Markdown uses image, attachment, file link or highlight syntax that needs rendering. */
export const hasRichMarkdown = (markdown: string): boolean =>
  /!\[[^\]\n]*\]\([^)\s]+/.test(markdown) ||
  markdown.includes(`](${ATTACHMENT_SCHEME}`) ||
  FILE_LINK.test(markdown) ||
  /(?<![\w=])==(?=\S)[^=\n]*?\S==(?![\w=])/.test(markdown);
