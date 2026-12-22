import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { startFakeBoard, type FakeBoard } from "./helpers/fake-board";

const SGID = "eyJfcmFpbHMiOnsiZGF0YSI6ImdpZDovL2Zpenp5L0Jsb2IvMSJ9fQ==--0a1b2c3d4e5f";
const OPEN = `<action-text-attachment sgid="${SGID}" content-type="image/png" filename="home.png" filesize="268288" caption="首页截图">`;
const ATTACHMENT = `${OPEN}<figure class="attachment"><img src="https://fizzy.example/home.png"><figcaption>首页截图 <span>262 KB</span> <a href="#">Download</a></figcaption></figure></action-text-attachment>`;
const REFERENCE = `![首页截图](fizzy-attachment:${SGID})`;

let board: FakeBoard;

beforeAll(() => {
  board = startFakeBoard({
    cards: [
      {
        number: 7,
        title: "Checkout",
        description: "问题\n首页打不开。\n[首页截图]",
        description_html: `<h2>问题</h2><p>首页打不开。</p>${ATTACHMENT}`,
        column: { id: "inprogress-id", name: "IN PROGRESS" },
        assignees: [{ id: "me", name: "Me" }],
        steps: [
          { id: "s1", content: "Design", completed: true },
          { id: "s2", content: "Build", completed: false },
        ],
      },
    ],
    comments: {
      7: [
        {
          id: "c-1",
          creator: { name: "Me" },
          body: { plain_text: "note: 见截图 [首页截图]", html: `<p>note: 见截图</p>${ATTACHMENT}` },
        },
      ],
    },
  });
});

afterAll(() => board.stop());

// Agents pipe `2>&1` into a JSON parser, so --json must be silent on both streams
// apart from the envelope itself.
test("--json prints one JSON document and no progress line on either stream", async () => {
  const commands = [
    ["flow", "show", "7", "--json"],
    ["flow", "show", "7", "--check", "2", "--json"],
    ["flow", "list", "--json"],
    ["flow", "work", "--json"],
    ["flow", "edit", "7", "--draft", "--json"],
    ["flow", "step", "add", "7", "Ship", "--json"],
    ["flow", "columns", "--json"],
    ["flow", "comment", "7", "noted", "--json"],
    ["flow", "doctor", "--json"],
  ];

  for (const args of commands) {
    const { stdout, stderr, exitCode } = await board.run(args);
    expect([args.join(" "), exitCode, stderr]).toEqual([args.join(" "), 0, ""]);
    expect(JSON.parse(stdout).ok).toBe(true);
    expect(stdout.trim().split("\n")).toHaveLength(1);
  }

  // Without --json the progress line is still there for a person, on stderr only.
  const plain = await board.run(["flow", "show", "7"]);
  expect(plain.stderr).toContain("Loading card details...");
  expect(plain.stdout).not.toContain("Loading card details...");
});

test("flow show and the edit draft carry the attachment as a reference line", async () => {
  const json = JSON.parse((await board.run(["flow", "show", "7", "--json"])).stdout).data;
  expect(json.card.description.split("\n")).toContain(REFERENCE);
  expect(json.comments[0].body.plain_text.split("\n")).toContain(REFERENCE);

  const text = (await board.run(["flow", "show", "7"])).stdout;
  expect(text.split("\n")).toContain(REFERENCE);
  expect(text).not.toContain("Download");

  const draftPath = (await board.run(["flow", "edit", "7", "--draft"])).stdout.trim();
  expect(readFileSync(draftPath, "utf8").split("\n")).toContain(REFERENCE);
});

test("flow edit --desc keeps the attachment, refuses to lose it, and drops it only on request", async () => {
  const draftPath = (await board.run(["flow", "edit", "7", "--draft"])).stdout.trim();
  const draft = readFileSync(draftPath, "utf8");
  const edited = join(board.projectDir, "edited.md");
  const cardWrites = () =>
    board.writes.filter((write) => write.path === "/1/cards/7" || write.path === "/1/cards/7.json");

  writeFileSync(edited, draft.replace("首页打不开。", "首页偶尔打不开。"));
  board.writes.length = 0;
  expect((await board.run(["flow", "edit", "7", "--desc", edited])).exitCode).toBe(0);
  expect(cardWrites().map((write) => (write.body as { description: string }).description)).toEqual([
    `<h2>问题</h2>\n<p>首页偶尔打不开。</p>\n${OPEN}</action-text-attachment>`,
  ]);
  // The draft's steps match the card's, so no step is rewritten.
  expect(board.writes).toHaveLength(1);

  writeFileSync(edited, draft.replace(REFERENCE, ""));
  board.writes.length = 0;
  const refused = await board.run(["flow", "edit", "7", "--desc", edited]);
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stdout + refused.stderr).toContain("would remove 1 attachment from card #7");
  expect(refused.stdout + refused.stderr).toContain("首页截图 (home.png)");
  expect(board.writes).toEqual([]);

  const dropped = await board.run(["flow", "edit", "7", "--desc", edited, "--drop-attachments"]);
  expect(dropped.exitCode).toBe(0);
  expect(cardWrites().map((write) => (write.body as { description: string }).description)).toEqual([
    "<h2>问题</h2>\n<p>首页打不开。</p>",
  ]);
});

test("flow comment --attach takes files and images from anywhere and refuses other types", async () => {
  const doc = join(board.homeDir, "客户反馈 (1).doc");
  const png = join(board.homeDir, "shot.png");
  const key = join(board.homeDir, "id_ed25519");
  writeFileSync(doc, "word");
  writeFileSync(png, new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  writeFileSync(key, "secret");

  const refused = await board.run(["flow", "comment", "7", "x", "--attach", doc, "--attach", key]);
  expect(refused.exitCode).not.toBe(0);
  expect(refused.stdout + refused.stderr).toContain(key);
  expect(board.uploads).toEqual([]);
  const before = board.comments.length;

  const args = ["flow", "comment", "7", "原件", "--no-prefix", "--attach", doc, "--attach", png];
  expect((await board.run(args)).exitCode).toBe(0);
  expect(board.uploads).toContainEqual({
    filename: "客户反馈 (1).doc",
    contentType: "application/msword",
    bytes: 4,
  });
  expect(board.uploads).toContainEqual({
    filename: "shot.png",
    contentType: "image/png",
    bytes: 4,
  });
  expect(board.comments.slice(before).map((comment) => comment.body)).toEqual([
    [
      "<p>原件</p>",
      '<action-text-attachment sgid="sgid-2" content-type="application/msword" filename="客户反馈 (1).doc"></action-text-attachment>',
      '<action-text-attachment sgid="sgid-1" content-type="image/png" filename="shot.png"></action-text-attachment>',
    ].join("\n"),
  ]);
});

test("flow step add, rename and remove call only the step endpoints", async () => {
  board.writes.length = 0;

  const added = await board.run(["flow", "step", "add", "7", "Write release notes"]);
  const renamed = await board.run(["flow", "step", "rename", "7", "2", "Build and test"]);
  const removed = await board.run(["flow", "step", "remove", "7", "1"]);
  const outOfRange = await board.run(["flow", "step", "remove", "7", "5"]);

  expect(added.stdout.trim()).toBe("Added step #3 on card #7: Write release notes");
  expect(renamed.stdout.trim()).toBe("Renamed step #2 on card #7: Build and test");
  expect(removed.stdout.trim()).toBe("Removed step #1 from card #7: Design");
  expect(outOfRange.exitCode).not.toBe(0);
  expect(outOfRange.stdout + outOfRange.stderr).toContain("Step #5 is out of range");
  expect(board.writes).toEqual([
    {
      method: "POST",
      path: "/1/cards/7/steps.json",
      body: { content: "Write release notes", completed: false },
    },
    { method: "PATCH", path: "/1/cards/7/steps/s2", body: { content: "Build and test" } },
    { method: "DELETE", path: "/1/cards/7/steps/s1", body: undefined },
  ]);
});
