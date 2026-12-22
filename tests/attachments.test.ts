import { Effect } from "effect";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCardEditDraft } from "../src/cli/flow-content";
import { ValidationError } from "../src/domain/errors";
import type { Step } from "../src/domain/models";
import type { FizzyApi } from "../src/ports/fizzy-api";
import { markdownishText, planStepSync } from "../src/use-cases/flow-card-content";
import {
  add,
  addComment,
  addStep,
  edit,
  editComment,
  removeStep,
  renameStep,
  standardizeCard,
} from "../src/use-cases/flow-service";

// Shaped like real signed ids: base64 payload, `--`, hex signature.
const SGID_HOME = "eyJfcmFpbHMiOnsiZGF0YSI6ImdpZDovL2Zpenp5L0Jsb2IvMSJ9fQ==--0a1b2c3d4e5f";
const SGID_CART = "eyJfcmFpbHMiOnsiZGF0YSI6ImdpZDovL2Zpenp5L0Jsb2IvMiJ9fQ_-x--99887766aabb";
const SGID_PDF = "eyJfcmFpbHMiOnsiZGF0YSI6ImdpZDovL2Zpenp5L0Jsb2IvMyJ9fQ==--c0ffee001122";

// What Fizzy returns: the stored element with the rendered figure inside it.
const image = (sgid: string, filename: string, caption?: string) => {
  const open = `<action-text-attachment sgid="${sgid}" content-type="image/png" url="https://fizzy.example/blobs/${filename}" filename="${filename}" filesize="268288" width="1280" height="720" previewable="true" presentation="gallery"${caption === undefined ? "" : ` caption="${caption}"`}>`;
  const figure = `<figure class="attachment attachment--preview attachment--png">
    <img src="https://fizzy.example/blobs/${filename}" width="1280" height="720">
    <figcaption class="attachment__caption">
        ${caption ?? filename}
        <span class="attachment__size">262 KB</span>
        <a href="https://fizzy.example/blobs/${filename}?disposition=attachment">Download</a>
    </figcaption>
  </figure>`;
  return { open, html: `${open}${figure}</action-text-attachment>` };
};

const home = image(SGID_HOME, "home.png", "首页 [v2] &amp; &quot;购物车&quot;");
const cart = image(SGID_CART, "cart.png");
const pdfOpen = `<action-text-attachment sgid="${SGID_PDF}" content-type="application/pdf" url="https://fizzy.example/blobs/spec.pdf" filename="spec_v2.pdf" filesize="90210">`;
const pdf = `${pdfOpen}<figure class="attachment attachment--file attachment--pdf"><figcaption class="attachment__caption">spec_v2.pdf <span class="attachment__size">88 KB</span> <a href="https://fizzy.example/blobs/spec.pdf">Download</a></figcaption></figure></action-text-attachment>`;

const descriptionHtml = [
  "<h2>问题</h2>",
  "<p>客户反馈首页打不开。</p>",
  home.html,
  cart.html,
  "<ul><li>第一点</li><li>第二点</li></ul>",
  '<pre><code class="language-sh">- not a list\n  # not a heading\n</code></pre>',
  pdf,
  "<p>结尾。</p>",
].join("\n");

const steps: Step[] = [
  { id: "s1", content: "复现问题", completed: true },
  { id: "s2", content: "修复", completed: false },
];

const cardApi = (html = descriptionHtml) => {
  const descriptions: string[] = [];
  const stepCalls: string[] = [];
  let uploads = 0;
  const api = {
    showCard: () => Effect.succeed({ number: 42, title: "Card", descriptionHtml: html, steps }),
    updateCard: (_number: number, input: { description?: string }) => {
      if (input.description !== undefined) descriptions.push(input.description);
      return Effect.succeed(undefined);
    },
    uploadFile: () => {
      uploads += 1;
      return Effect.succeed("sgid-new");
    },
    tagCard: () => Effect.succeed(undefined),
    updateStep: (_number: number, id: string, input: object) => {
      stepCalls.push(`update ${id} ${JSON.stringify(input)}`);
      return Effect.succeed(undefined);
    },
    createStep: (_number: number, content: string) => {
      stepCalls.push(`create ${content}`);
      return Effect.succeed(undefined);
    },
    deleteStep: (_number: number, id: string) => {
      stepCalls.push(`delete ${id}`);
      return Effect.succeed(undefined);
    },
    identity: () => Effect.succeed({ userId: "me" }),
    listCards: () => Effect.succeed([]),
    listColumns: () => Effect.succeed([]),
  } as unknown as FizzyApi;
  const env = {
    config: { board: "board-1", flow: { columns: {}, users: {} } },
    cacheRepo: { write: () => Effect.succeed(undefined) },
    api,
  } as never;
  return { env, descriptions, stepCalls, uploads: () => uploads };
};

const draft = (body: string) =>
  `# Card\n\n## Tags\n\n${body}\n\n## Steps\n\n- [x] 复现问题\n- [ ] 修复\n`;

const openTags = (html: string) => html.match(/<action-text-attachment\b[^>]*>/g) ?? [];

test("a description with attachments survives the Markdown round trip", async () => {
  const markdown = markdownishText(descriptionHtml);

  // One line per attachment: an image form, and a link form for the file.
  expect(markdown.split("\n")).toContain(
    `![首页 \\[v2\\] &amp; "购物车"](fizzy-attachment:${SGID_HOME})`,
  );
  expect(markdown.split("\n")).toContain(`![](fizzy-attachment:${SGID_CART})`);
  expect(markdown.split("\n")).toContain(`[spec\\_v2.pdf](fizzy-attachment:${SGID_PDF} (88 KB))`);
  expect(markdown).not.toContain("Download");
  expect(markdown).toContain("```sh\n- not a list\n  # not a heading\n```");

  const { env, descriptions, stepCalls, uploads } = cardApi();
  await Effect.runPromise(edit(env, 42, { description: draft(markdown) }));

  const written = descriptions[0]!;
  // The stored elements come back attribute for attribute, in place, without an upload.
  expect(openTags(written)).toEqual([home.open, cart.open, pdfOpen]);
  expect(uploads()).toBe(0);
  expect(written).not.toContain("<figure");
  expect(written).toContain("<p>客户反馈首页打不开。</p>");
  expect(written).toContain("<li>第一点</li>");
  expect(written).toContain(
    '<pre><code class="language-sh">- not a list\n  # not a heading\n</code></pre>',
  );
  expect(written.indexOf(SGID_CART)).toBeLessThan(written.indexOf("第一点"));
  expect(written.indexOf("结尾")).toBeGreaterThan(written.indexOf(SGID_PDF));
  expect(stepCalls).toEqual([]);

  // What was written reads back as the same Markdown.
  expect(markdownishText(written)).toBe(markdown);
});

test("a file attachment with an awkward name round-trips through card and comment edits", async () => {
  const filename = "反馈 “终稿”  (1) [v2] &amp; &quot;签字&quot;　_final_.doc";
  const file = (caption: string) =>
    `<action-text-attachment sgid="${SGID_PDF}" content-type="application/msword" url="/blobs/x.doc" filename="${filename}" filesize="4121646"${caption}>`;

  for (const open of [file(""), file(' caption="第三次 (客户) 反馈"')]) {
    const html = `<p>原件</p>\n${open}<div class="attachment attachment--file"><strong>x</strong> <span>3.93 MB</span></div></action-text-attachment>`;
    const markdown = markdownishText(html);
    expect(markdown).toContain("3.9 MB");
    // The real name stays visible when a caption takes its place.
    expect(markdown).toContain("签字");

    const card = cardApi(html);
    await Effect.runPromise(edit(card.env, 42, { description: draft(markdown) }));
    const comment = commentApi(html);
    await Effect.runPromise(editComment(comment.env, 42, "c-1", markdown, { noPrefix: true }));

    expect(card.uploads()).toBe(0);
    for (const written of [card.descriptions[0]!, comment.posted[0]!]) {
      expect(written).toBe(`<p>原件</p>\n${open}</action-text-attachment>`);
      expect(markdownishText(written)).toBe(markdown);
    }
  }
});

// A card is written by other people; its draft is written back with the reader's files.
const LOCAL = "private.png";
let work: string;
let previousState: string | undefined;
beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "fizzyx-remote-"));
  writeFileSync(join(work, LOCAL), new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(join(work, "private.txt"), "secret");
  previousState = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(work, "state");
});
afterAll(() => {
  if (previousState === undefined) delete process.env.XDG_STATE_HOME;
  else process.env.XDG_STATE_HOME = previousState;
  rmSync(work, { recursive: true, force: true });
});

test("remote text that names a local file never uploads it when the draft is written back", async () => {
  const image = `![x](${LOCAL})`;
  const remote = {
    link: '<p><a href="private.txt">x</a> <a href="attach:private.txt">y</a></p>',
    "literal link": "<p>[x](attach:private.txt) and [y](private.txt)</p>",
    "literal image": `<p>${image}</p>`,
    "split by tags": `<p>![x]<b></b>(${LOCAL}) [y]<i></i>(attach:private.txt)</p>`,
    "escaped by the author": `<p>\\${image} !\\[x\\]\\(${LOCAL})</p>`,
    "image definition": `<p>![x]</p><p>[x]: ${LOCAL}</p>`,
    "escaped tag": `<p>&lt;img src="${LOCAL}"&gt; &lt;a href="attach:private.txt"&gt;x&lt;/a&gt; &lt;attach:private.txt&gt;</p>`,
    "twice-escaped tag": `<p>&amp;lt;img src="${LOCAL}"&amp;gt; &amp;#60;img src="${LOCAL}"&gt;</p>`,
    "code in a list": `<ul><li><pre>${image}</pre></li></ul>`,
    "code in a heading": `<h2><pre>${image}</pre></h2>`,
    "code after a literal fence": `<p>\`\`\`</p><pre>${image}</pre>`,
    "code after a literal tilde fence": `<ul><li>~~~</li></ul><pre>~~~\n${image}</pre>`,
    "code with a Steps heading": `<pre>## Steps</pre><h2>x</h2><pre>${image}</pre>`,
    "alt text": `<p><img alt="${image}" src="https://example.com/a.png"></p>`,
  };

  for (const [name, html] of Object.entries(remote)) {
    const target = cardApi(html);
    const card = {
      number: 42,
      title: `Card\n\n${image}`,
      descriptionHtml: html,
      tags: [`a:b\n\n${image}`],
      steps: [{ id: "s1", content: `复现问题\n\n## Notes\n\n${image}`, completed: false }],
    };
    const { path } = await Effect.runPromise(createCardEditDraft(card as never));
    await Effect.runPromise(
      edit(target.env, 42, {
        description: readFileSync(path, "utf8"),
        baseDir: work,
        allowOutside: true,
      }),
    );
    expect([name, target.uploads()]).toEqual([name, 0]);
    expect(target.descriptions[0]).not.toMatch(/<img|<action-text-attachment|href="attach:/);

    // The same text copied from a comment into a new one.
    const comment = commentApi("");
    await Effect.runPromise(
      addComment(comment.env, 42, markdownishText(html), { baseDir: work, allowOutside: true }),
    );
    expect(comment.posted[0]).not.toMatch(/<img|<action-text-attachment|href="attach:/);
  }
});

test("escaped remote text reads back as the text it was", async () => {
  const html = `<p>见 [x](${LOCAL}) &lt;img&gt; a &lt; b &amp;amp; [注]: \`\`\`</p>`;
  const markdown = markdownishText(html);
  const { env, descriptions } = cardApi(html);

  await Effect.runPromise(edit(env, 42, { description: draft(markdown) }));

  expect(descriptions[0]).toContain(`见 [x](${LOCAL}) &lt;img&gt; a &lt; b &amp;amp; [注]: \`\`\``);
  expect(markdownishText(descriptions[0]!)).toBe(markdown);
});

test("a hostile content type, file name or id cannot break out of the reference line", async () => {
  const break_ = `x) ![x](${LOCAL}) (`;
  const element = (sgid: string, type: string, filename: string) =>
    `<action-text-attachment sgid="${sgid}" content-type="${type}" filename="${filename}" filesize="2048" caption="c"></action-text-attachment>`;

  for (const stored of [
    element(SGID_PDF, `text/plain${break_}`, "README"),
    element(SGID_PDF, "text/plain\n\n![x](private.png)", "README"),
    element(SGID_PDF, "text/plain", `a.pdf${break_}`),
    element(SGID_PDF, "text/plain", `a\\) ![x](${LOCAL}) \\(\n\n.pdf`),
  ]) {
    const markdown = markdownishText(stored);
    expect(markdown.split("\n")).toHaveLength(1);
    const { env, descriptions, uploads } = cardApi(stored);
    await Effect.runPromise(
      edit(env, 42, { description: draft(markdown), baseDir: work, allowOutside: true }),
    );
    expect(uploads()).toBe(0);
    expect(descriptions).toEqual([stored]);
  }

  // An id that is not an id is not printed at all.
  const forged = element(`abc) ![x](${LOCAL}`, "text/plain", "a.pdf");
  expect(markdownishText(forged)).toBe("c");
});

test("changing a reference's text changes the caption and nothing else", async () => {
  const markdown = markdownishText(descriptionHtml)
    .replace(`![](fizzy-attachment:${SGID_CART})`, `![购物车 <新>](fizzy-attachment:${SGID_CART})`)
    .replace("[spec\\_v2.pdf]", "[规格说明]");
  const { env, descriptions } = cardApi();

  await Effect.runPromise(edit(env, 42, { description: draft(markdown) }));

  expect(openTags(descriptions[0]!)).toEqual([
    home.open,
    cart.open.replace(/>$/, ' caption="购物车 &lt;新&gt;">'),
    pdfOpen.replace(/>$/, ' caption="规格说明">'),
  ]);
});

test("an edit that would drop attachments is refused and names them", async () => {
  const markdown = markdownishText(descriptionHtml)
    .split("\n")
    .filter((line) => !line.includes(SGID_HOME) && !line.includes(SGID_PDF))
    .join("\n");
  const { env, descriptions, stepCalls } = cardApi();

  const error = await Effect.runPromise(
    Effect.flip(edit(env, 42, { description: draft(markdown) })),
  );

  expect(error).toBeInstanceOf(ValidationError);
  const message = (error as ValidationError).message;
  expect(message).toContain("would remove 2 attachments from card #42");
  expect(message).toContain('首页 [v2] & "购物车" (home.png)');
  expect(message).toContain("spec_v2.pdf");
  expect(message).not.toContain("cart.png");
  expect(message).toContain("--drop-attachments");
  expect(descriptions).toEqual([]);
  expect(stepCalls).toEqual([]);
});

test("--drop-attachments removes exactly the attachments left out", async () => {
  const markdown = markdownishText(descriptionHtml)
    .split("\n")
    .filter((line) => !line.includes(SGID_HOME))
    .join("\n");
  const { env, descriptions } = cardApi();

  await Effect.runPromise(edit(env, 42, { description: draft(markdown), dropAttachments: true }));

  expect(openTags(descriptions[0]!)).toEqual([cart.open, pdfOpen]);
});

test("a cut-off, unknown or broken reference fails the edit instead of being written as text", async () => {
  const markdown = markdownishText(descriptionHtml);
  const cases = [
    // The id lost its tail in a terminal copy.
    markdown.replace(SGID_HOME, SGID_HOME.slice(0, 30)),
    // A space broke the link, so Markdown sees plain text.
    markdown.replace(SGID_HOME, `${SGID_HOME.slice(0, 20)} ${SGID_HOME.slice(20)}`),
    markdown.replace(`fizzy-attachment:${SGID_CART}`, "fizzy-attachment:"),
  ];

  for (const body of cases) {
    const { env, descriptions } = cardApi();
    const error = await Effect.runPromise(Effect.flip(edit(env, 42, { description: draft(body) })));
    expect(error).toBeInstanceOf(ValidationError);
    expect((error as ValidationError).message).toMatch(/(unknown|malformed) attachment reference/);
    expect(descriptions).toEqual([]);
  }
});

test("attachments without an sgid are kept by URL, or refused when nothing can refer to them", async () => {
  const remoteOpen =
    '<action-text-attachment content-type="image/png" url="https://cdn.example/a.png?x=1&amp;y=2" caption="外链图">';
  const opaqueOpen = '<action-text-attachment content-type="application/x-widget">';
  const remote = `<p>说明</p>${remoteOpen}<figure><img src="https://cdn.example/a.png?x=1&amp;y=2"></figure></action-text-attachment>`;

  const kept = cardApi(remote);
  const markdown = markdownishText(remote);
  expect(markdown).toContain("![外链图](https://cdn.example/a.png?x=1&y=2)");
  await Effect.runPromise(edit(kept.env, 42, { description: draft(markdown) }));
  expect(kept.descriptions).toEqual([`<p>说明</p>\n${remoteOpen}</action-text-attachment>`]);

  const lost = cardApi(remote);
  const error = await Effect.runPromise(
    Effect.flip(edit(lost.env, 42, { description: draft("说明") })),
  );
  expect((error as ValidationError).message).toContain("外链图");
  expect(lost.descriptions).toEqual([]);

  const opaque = cardApi(`<p>说明</p>${opaqueOpen}<span>Widget 7</span></action-text-attachment>`);
  const body = draft(
    markdownishText(`<p>说明</p>${opaqueOpen}<span>Widget 7</span></action-text-attachment>`),
  );
  const refused = await Effect.runPromise(Effect.flip(edit(opaque.env, 42, { description: body })));
  expect((refused as ValidationError).message).toContain("Widget 7");
  expect(opaque.descriptions).toEqual([]);
  await Effect.runPromise(edit(opaque.env, 42, { description: body, dropAttachments: true }));
  expect(opaque.descriptions).toHaveLength(1);
});

test("a reference shown inside a code block is documentation, not an attachment", async () => {
  const markdown = `${markdownishText(descriptionHtml)}\n\n\`\`\`\n![x](fizzy-attachment:abc)\n\`\`\``;
  const { env, descriptions } = cardApi();

  await Effect.runPromise(edit(env, 42, { description: draft(markdown) }));

  expect(openTags(descriptions[0]!)).toHaveLength(3);
  expect(descriptions[0]).toContain("![x](fizzy-attachment:abc)");
});

test("a new card or comment may carry a reference; a lone file link is still rendered", async () => {
  const created: string[] = [];
  const { env } = cardApi();
  const api = (env as { api: FizzyApi }).api;
  api.createCard = (input) => {
    created.push(input.description);
    return Effect.succeed({ number: 50, title: input.title });
  };
  api.triageCard = () => Effect.succeed(undefined);
  api.showCard = () =>
    Effect.succeed({ number: 50, title: "New", column: { id: "todo", name: "TODO" } });

  await Effect.runPromise(
    add(env, {
      title: "New",
      description: `See the spec.\n\n[spec](fizzy-attachment:${SGID_PDF})\n\n## Steps\n\n- [ ] Read`,
    }),
  );

  expect(created).toEqual([
    `<p>See the spec.</p>\n<action-text-attachment sgid="${SGID_PDF}" caption="spec"></action-text-attachment>`,
  ]);
});

const commentApi = (html: string) => {
  const posted: string[] = [];
  const api = {
    listComments: () => Effect.succeed([{ id: "c-1", body: { html } }]),
    comment: (_number: number, body: string) => (posted.push(body), Effect.succeed(undefined)),
    updateComment: (_number: number, _id: string, body: string) => (
      posted.push(body),
      Effect.succeed(undefined)
    ),
  } as unknown as FizzyApi;
  return { env: { config: {}, api } as never, posted };
};

test("editing a comment keeps its attachments by reference and refuses to lose them", async () => {
  const html = `<p>note: 见截图</p>${home.html}`;
  const markdown = markdownishText(html);
  expect(markdown).toContain(`(fizzy-attachment:${SGID_HOME})`);

  const kept = commentApi(html);
  await Effect.runPromise(
    editComment(kept.env, 42, "c-1", markdown.replace("note: ", ""), { noPrefix: true }),
  );
  expect(kept.posted).toEqual([`<p>见截图</p>\n${home.open}</action-text-attachment>`]);

  const lost = commentApi(html);
  const error = await Effect.runPromise(Effect.flip(editComment(lost.env, 42, "c-1", "见截图")));
  expect((error as ValidationError).message).toContain(
    "would remove 1 attachment from comment c-1 on card #42",
  );
  expect(lost.posted).toEqual([]);

  await Effect.runPromise(editComment(lost.env, 42, "c-1", "见截图", { dropAttachments: true }));
  expect(lost.posted).toEqual(["<p>note: 见截图</p>"]);
});

test("a new comment can reuse an attachment by reference", async () => {
  const { env, posted } = commentApi("");

  await Effect.runPromise(
    addComment(env, 42, `同一张图\n\n![首页](fizzy-attachment:${SGID_HOME})`, { noPrefix: true }),
  );

  expect(posted).toEqual([
    `<p>同一张图</p>\n<action-text-attachment sgid="${SGID_HOME}" caption="首页"></action-text-attachment>`,
  ]);
});

test("standardizing a card leaves a description with attachments alone", async () => {
  const { env } = cardApi(`<p>Legacy card</p>${home.html}`);
  const api = (env as { api: FizzyApi }).api;
  let rewritten = false;
  api.updateCardDescription = () => {
    rewritten = true;
    return Effect.succeed(undefined);
  };

  const result = await Effect.runPromise(standardizeCard(env, 42));

  expect(result.descriptionUpdated).toBe(false);
  expect(rewritten).toBe(false);
});

test("draft steps are matched by text, so removing or inserting one never moves a tick", () => {
  const existing = [
    { id: "a", content: "Design", completed: true },
    { id: "b", content: "Build", completed: false },
    { id: "c", content: "Ship", completed: true },
    { id: "d", content: "Ship", completed: false },
  ];

  // First step removed, one inserted; the draft was hand-written with every box open.
  expect(
    planStepSync(existing.slice(0, 3), [
      { content: "Build", completed: false },
      { content: "Review", completed: false },
      { content: "Ship", completed: false },
    ]),
  ).toEqual({
    updates: [{ stepId: "a", input: { content: "Review", completed: false } }],
    creates: [],
    deletes: [],
  });

  // Ticking through the draft works; duplicates are each consumed once.
  expect(
    planStepSync(existing, [
      { content: "Design", completed: true },
      { content: "Build", completed: true },
      { content: "Ship", completed: false },
      { content: "Ship", completed: true },
      { content: "Announce", completed: false },
    ]),
  ).toEqual({
    updates: [
      { stepId: "b", input: { completed: true } },
      { stepId: "d", input: { completed: true } },
    ],
    creates: [{ content: "Announce", completed: false }],
    deletes: [],
  });

  expect(planStepSync(existing, [{ content: "Build", completed: false }]).deletes).toEqual([
    "a",
    "c",
    "d",
  ]);
});

test("step add, remove and rename change one step and never write the description", async () => {
  const { env, descriptions, stepCalls } = cardApi();

  expect(await Effect.runPromise(addStep(env, 42, "  验证  "))).toEqual({
    number: 42,
    index: 3,
    content: "验证",
  });
  expect(await Effect.runPromise(renameStep(env, 42, 1, "复现并记录"))).toMatchObject({
    index: 1,
    previous: "复现问题",
  });
  expect(await Effect.runPromise(removeStep(env, 42, 2))).toMatchObject({ content: "修复" });

  expect(stepCalls).toEqual(["create 验证", 'update s1 {"content":"复现并记录"}', "delete s2"]);
  expect(descriptions).toEqual([]);

  for (const bad of [removeStep(env, 42, 3), removeStep(env, 42, 0), renameStep(env, 42, 9, "x")]) {
    expect(await Effect.runPromise(Effect.flip(bad))).toBeInstanceOf(ValidationError);
  }
  expect(await Effect.runPromise(Effect.flip(addStep(env, 42, "  ")))).toBeInstanceOf(
    ValidationError,
  );
  expect(stepCalls).toHaveLength(3);
});
