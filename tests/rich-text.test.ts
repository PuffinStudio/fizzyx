import { Effect } from "effect";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { ValidationError } from "../src/domain/errors";
import type { FizzyApi } from "../src/ports/fizzy-api";
import { add, addComment, editComment } from "../src/use-cases/flow-service";
import type { UploadFile } from "../src/use-cases/rich-text";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9, 9]);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "fizzyx-rich-"));
  dirs.push(dir);
  return dir;
};

const fakeApi = () => {
  const uploads: UploadFile[] = [];
  const posted: string[] = [];
  const api = {
    uploadFile: (file: UploadFile) => {
      uploads.push(file);
      return Effect.succeed(`sgid-${uploads.length}`);
    },
    comment: (_number: number, body: string) => {
      posted.push(body);
      return Effect.succeed(undefined);
    },
    listComments: () => Effect.succeed([{ id: "c-1", body: { html: "<p>old</p>" } }]),
    updateComment: (_number: number, _id: string, body: string) => {
      posted.push(body);
      return Effect.succeed(undefined);
    },
  } as unknown as FizzyApi;
  return { api, uploads, posted };
};

const env = (api: FizzyApi) => ({ config: {}, api }) as never;

test("local images upload once each and become captioned attachments; remote images stay", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "shots"));
  writeFileSync(join(dir, "shots", "截图 1.png"), PNG);
  writeFileSync(join(dir, "b.jpg"), JPEG);
  const { api, uploads, posted } = fakeApi();

  await Effect.runPromise(
    editComment(
      env(api),
      922,
      "c-1",
      [
        "Intro",
        "",
        '![详情 "A" & B](shots/截图%201.png)',
        "![again](shots/截图%201.png)",
        "",
        "![](b.jpg)",
        "",
        "![remote](https://example.com/x.png)",
      ].join("\n"),
      { baseDir: dir, noPrefix: true },
    ),
  );

  expect(uploads.map((file) => [file.filename, file.contentType, file.bytes.length])).toEqual([
    ["截图 1.png", "image/png", PNG.length],
    ["b.jpg", "image/jpeg", JPEG.length],
  ]);
  expect(posted).toEqual([
    [
      "<p>Intro</p>",
      '<action-text-attachment sgid="sgid-1" content-type="image/png" filename="截图 1.png" caption="详情 &quot;A&quot; &amp; B"></action-text-attachment>',
      '<action-text-attachment sgid="sgid-1" content-type="image/png" filename="截图 1.png" caption="again"></action-text-attachment>',
      '<action-text-attachment sgid="sgid-2" content-type="image/jpeg" filename="b.jpg"></action-text-attachment>',
      '<p><img src="https://example.com/x.png" alt="remote" /></p>',
    ].join("\n"),
  ]);
});

test("a missing or non-image file fails before any upload or post", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "ok.png"), PNG);
  writeFileSync(join(dir, "notes.png"), "plain text");
  const { api, uploads, posted } = fakeApi();

  const error = await Effect.runPromise(
    Effect.flip(
      addComment(env(api), 7, "![a](ok.png)\n\n![b](missing.png)\n\n![c](notes.png)", {
        baseDir: dir,
      }),
    ),
  );

  expect(error).toBeInstanceOf(ValidationError);
  expect(error.message).toContain(`image not found: ${join(dir, "missing.png")}`);
  expect(error.message).toContain(`not a PNG, JPEG, GIF or WebP image: ${join(dir, "notes.png")}`);
  expect(uploads).toEqual([]);
  expect(posted).toEqual([]);
});

test("images outside the Markdown directory or without an image extension are refused unless allowed", async () => {
  const outside = tempDir();
  const dir = join(outside, "notes");
  mkdirSync(dir);
  writeFileSync(join(outside, "secret.png"), PNG);
  writeFileSync(join(dir, "id_ed25519"), "-----BEGIN OPENSSH PRIVATE KEY-----");
  symlinkSync(join(outside, "secret.png"), join(dir, "link.png"));
  const body = `![a](../secret.png)\n\n![b](${join(outside, "secret.png")})\n\n![c](link.png)\n\n![d](id_ed25519)`;
  const { api, uploads, posted } = fakeApi();

  const error = await Effect.runPromise(
    Effect.flip(addComment(env(api), 7, body, { baseDir: dir })),
  );

  expect(error).toBeInstanceOf(ValidationError);
  // `../secret.png` and the absolute path are the same file; the symlink is resolved too.
  for (const name of [join(outside, "secret.png"), join(dir, "link.png")]) {
    expect(error.message).toContain(
      `image outside ${dir}: ${name} (pass --allow-image-paths-outside`,
    );
  }
  expect(error.message).toContain(
    `not a .png, .jpg, .jpeg, .gif or .webp file: ${join(dir, "id_ed25519")}`,
  );
  expect(uploads).toEqual([]);
  expect(posted).toEqual([]);

  await Effect.runPromise(
    addComment(env(api), 7, "![a](../secret.png)", { baseDir: dir, allowOutside: true }),
  );
  expect(uploads.map((file) => file.filename)).toEqual(["secret.png"]);
});

test("an attach: link uploads the file with its type and name; other links stay links", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs", "客户反馈 (1).doc"), "word");
  writeFileSync(join(dir, "报价.XLSX"), "sheet");
  writeFileSync(join(dir, "客户.doc"), "not named by attach:");
  const { api, uploads, posted } = fakeApi();

  await Effect.runPromise(
    addComment(
      env(api),
      7,
      [
        "[第三次 **反馈**](attach:docs/客户反馈%20(1).doc)",
        "",
        "[报价.XLSX](attach:./报价.XLSX)",
        "",
        "[code](客户.doc) [web](https://example.com/a.pdf) `[x](attach:missing.pdf)`",
      ].join("\n"),
      { baseDir: dir, noPrefix: true },
    ),
  );

  expect(uploads.map((file) => [file.filename, file.contentType, file.bytes.length])).toEqual([
    ["客户反馈 (1).doc", "application/msword", 4],
    ["报价.XLSX", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", 5],
  ]);
  expect(posted).toEqual([
    [
      '<action-text-attachment sgid="sgid-1" content-type="application/msword" filename="客户反馈 (1).doc" caption="第三次 反馈"></action-text-attachment>',
      '<action-text-attachment sgid="sgid-2" content-type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" filename="报价.XLSX"></action-text-attachment>',
      '<p><a href="%E5%AE%A2%E6%88%B7.doc">code</a> <a href="https://example.com/a.pdf">web</a> <code>[x](attach:missing.pdf)</code></p>',
    ].join("\n"),
  ]);
});

test("a card description whose only markup is an attach: link still attaches the file", async () => {
  const dir = tempDir();
  writeFileSync(join(dir, "spec.pdf"), "%PDF-1.7");
  const { api, uploads } = fakeApi();
  const created: string[] = [];
  Object.assign(api, {
    listColumns: () => Effect.succeed([{ id: "todo", name: "TODO" }]),
    createCard: (input: { title: string; description: string }) => {
      created.push(input.description);
      return Effect.succeed({ number: 50, title: input.title });
    },
    triageCard: () => Effect.succeed(undefined),
    showCard: () =>
      Effect.succeed({ number: 50, title: "New", column: { id: "todo", name: "TODO" } }),
    createStep: () => Effect.succeed(undefined),
    identity: () => Effect.succeed({ userId: "me" }),
    listCards: () => Effect.succeed([]),
  });

  await Effect.runPromise(
    add(
      {
        config: { board: "board-1", flow: { columns: {}, users: {} } },
        cacheRepo: { write: () => Effect.succeed(undefined) },
        api,
      } as never,
      {
        title: "New",
        description: "[spec](attach:spec.pdf)\n\n## Steps\n\n- [ ] Read",
        baseDir: dir,
      },
    ),
  );

  expect(uploads.map((file) => file.contentType)).toEqual(["application/pdf"]);
  expect(created).toEqual([
    '<action-text-attachment sgid="sgid-1" content-type="application/pdf" filename="spec.pdf" caption="spec"></action-text-attachment>',
  ]);
});

test("a missing, outside or disguised file is refused before any upload or post", async () => {
  const outside = tempDir();
  const dir = join(outside, "notes");
  mkdirSync(dir);
  writeFileSync(join(outside, "contract.pdf"), "%PDF-1.7");
  writeFileSync(join(dir, "ok.docx"), "word");
  writeFileSync(join(dir, ".env"), "TOKEN=1");
  symlinkSync(join(dir, ".env"), join(dir, "readme.txt"));
  const { api, uploads, posted } = fakeApi();

  const error = await Effect.runPromise(
    Effect.flip(
      addComment(
        env(api),
        7,
        "[a](attach:ok.docx) [b](attach:gone.pdf) [c](attach:../contract.pdf) [d](attach:readme.txt) ![e](ok.docx)",
        { baseDir: dir },
      ),
    ),
  );

  expect(error).toBeInstanceOf(ValidationError);
  expect(error.message).toContain(`file not found: ${join(dir, "gone.pdf")}`);
  expect(error.message).toContain(`file outside ${dir}: ${join(outside, "contract.pdf")}`);
  expect(error.message).toContain(
    `symlink to a file type that cannot be attached: ${join(dir, "readme.txt")}`,
  );
  expect(error.message).toContain(
    `not a .png, .jpg, .jpeg, .gif or .webp file: ${join(dir, "ok.docx")}`,
  );
  expect(uploads).toEqual([]);
  expect(posted).toEqual([]);

  await Effect.runPromise(
    addComment(env(api), 7, "[c](attach:../contract.pdf)", { baseDir: dir, allowOutside: true }),
  );
  expect(uploads.map((file) => file.filename)).toEqual(["contract.pdf"]);
});

test("a FIFO named like an image is refused instead of blocking the read", async () => {
  const dir = tempDir();
  expect(Bun.spawnSync(["mkfifo", join(dir, "pipe.png")]).exitCode).toBe(0);
  const { api, posted } = fakeApi();

  const error = await Effect.runPromise(
    Effect.flip(addComment(env(api), 7, "![p](pipe.png)", { baseDir: dir })),
  );

  expect(error.message).toContain(`not a file or larger than 20 MB: ${join(dir, "pipe.png")}`);
  expect(posted).toEqual([]);
}, 2000);

test("highlights map to Fizzy's stored editor markup, outside code only", async () => {
  const { api, posted } = fakeApi();

  await Effect.runPromise(
    addComment(
      env(api),
      7,
      "选 ==A== / ==已确认=={green} / ==A=={text:red}\n\n`==code==` a == b == c, if (a==b && c==d)",
    ),
  );

  expect(posted).toEqual([
    '<p>note: 选 <mark style="background-color:var(--highlight-bg-1);">A</mark> / <mark style="background-color:var(--highlight-bg-7);">已确认</mark> / <mark style="color:var(--highlight-3);">A</mark></p>\n<p><code>==code==</code> a == b == c, if (a==b &amp;&amp; c==d)</p>',
  ]);
});

test("an unknown highlight colour is rejected without posting", async () => {
  const { api, posted } = fakeApi();

  const error = await Effect.runPromise(Effect.flip(addComment(env(api), 7, "==x=={teal}")));

  expect(error).toBeInstanceOf(ValidationError);
  expect(error.message).toContain("{teal}");
  expect(posted).toEqual([]);
});
