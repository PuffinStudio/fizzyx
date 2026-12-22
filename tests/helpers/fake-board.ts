import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type FakeCard = Record<string, unknown> & { number: number; title: string };

export interface FakeBoard {
  projectDir: string;
  homeDir: string;
  comments: Array<{ card: number; body: string }>;
  closed: number[];
  patchedSteps: string[];
  /** Files uploaded through the direct-upload endpoint. */
  uploads: Array<{ filename: string; contentType: string; bytes: number }>;
  /** Every write the CLI made to a card or its steps, in order. */
  writes: Array<{ method: string; path: string; body: unknown }>;
  run: (
    args: string[],
    options?: { cwd?: string; env?: Record<string, string> },
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  stop: () => void;
}

/**
 * A Fizzy API double plus a configured project directory, so flow commands can be driven
 * through the real CLI entry point without touching a real board.
 */
export const startFakeBoard = (input: {
  cards: ReadonlyArray<FakeCard>;
  /** Comments per card number, as the API returns them. */
  comments?: Record<number, ReadonlyArray<unknown>>;
  flowYaml?: string;
}): FakeBoard => {
  const root = mkdtempSync(join(tmpdir(), "fizzyx-board-"));
  const projectDir = join(root, "project");
  const homeDir = join(root, "home");
  mkdirSync(projectDir, { recursive: true });
  const credentialsDir = join(homeDir, ".config", "fizzyx", "credentials");
  mkdirSync(credentialsDir, { recursive: true });
  writeFileSync(join(credentialsDir, "1.json"), JSON.stringify({ token: "demo-token" }));

  const comments: FakeBoard["comments"] = [];
  const closed: number[] = [];
  const patchedSteps: string[] = [];
  const writes: FakeBoard["writes"] = [];
  const uploads: FakeBoard["uploads"] = [];

  const api = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      if (path === "/my/identity.json") {
        return Response.json({ user: { id: "me", name: "Me", email: "me@example.com" } });
      }
      if (path === "/1/boards/board-1/columns.json" && req.method === "GET") {
        return Response.json([
          { id: "todo-id", name: "TODO" },
          { id: "inprogress-id", name: "IN PROGRESS" },
        ]);
      }
      if (path === "/1/cards.json" && req.method === "GET") {
        if (url.searchParams.get("indexed_by")) return Response.json([]);
        return Response.json(input.cards);
      }
      const cardMatch = path.match(/^\/1\/cards\/(\d+)(?:\.json)?$/);
      if (cardMatch && req.method === "GET") {
        const card = input.cards.find((item) => item.number === Number(cardMatch[1]));
        return card ? Response.json(card) : new Response("not found", { status: 404 });
      }
      if (cardMatch && req.method === "PATCH") {
        writes.push({ method: "PATCH", path, body: await req.json() });
        return Response.json({});
      }
      if (path === "/1/rails/active_storage/direct_uploads" && req.method === "POST") {
        const { blob } = (await req.json()) as { blob: Record<string, string> };
        uploads.push({ filename: blob.filename!, contentType: blob.content_type!, bytes: -1 });
        return Response.json({
          attachable_sgid: `sgid-${uploads.length}`,
          direct_upload: { url: `/disk/${uploads.length}`, headers: {} },
        });
      }
      const disk = path.match(/^\/disk\/(\d+)$/);
      if (disk && req.method === "PUT") {
        uploads[Number(disk[1]) - 1]!.bytes = (await req.arrayBuffer()).byteLength;
        return new Response(null, { status: 204 });
      }
      const sub = path.match(
        /^\/1\/cards\/(\d+)\/(comments\.json|closure\.json|steps(?:\.json|\/.+))$/,
      );
      if (sub) {
        const number = Number(sub[1]);
        if (sub[2] === "comments.json" && req.method === "GET") {
          return Response.json(input.comments?.[number] ?? []);
        }
        if (sub[2] === "comments.json" && req.method === "POST") {
          comments.push({ card: number, body: String((await req.json()).body ?? "") });
          return Response.json({});
        }
        if (sub[2] === "closure.json" && req.method === "POST") {
          closed.push(number);
          return Response.json({});
        }
        if (req.method === "PATCH") {
          patchedSteps.push(path);
          writes.push({ method: "PATCH", path, body: await req.json() });
          return Response.json({});
        }
        if (sub[2]!.startsWith("steps") && (req.method === "POST" || req.method === "DELETE")) {
          const body = req.method === "POST" ? await req.json() : undefined;
          writes.push({ method: req.method, path, body });
          return Response.json({});
        }
      }
      return new Response("not found", { status: 404 });
    },
  });

  writeFileSync(
    join(projectDir, ".fizzyx.yaml"),
    `api_url: http://127.0.0.1:${api.port}\naccount: 1\nboard: board-1\nflow:\n  columns:\n    todo: todo-id\n    in_progress: inprogress-id\n${input.flowYaml ?? ""}`,
  );

  const entry = join(import.meta.dir, "..", "..", "src", "main.ts");
  return {
    projectDir,
    homeDir,
    comments,
    closed,
    patchedSteps,
    writes,
    uploads,
    run: async (args, options) => {
      const proc = Bun.spawn(["bun", "run", entry, ...args], {
        cwd: options?.cwd ?? projectDir,
        env: {
          ...process.env,
          HOME: homeDir,
          XDG_STATE_HOME: join(homeDir, "state"),
          ...options?.env,
        } as NodeJS.ProcessEnv,
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { stdout, stderr, exitCode };
    },
    stop: () => {
      api.stop(true);
      rmSync(root, { recursive: true, force: true });
    },
  };
};
