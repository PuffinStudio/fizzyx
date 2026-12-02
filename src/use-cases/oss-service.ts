import { Effect } from "effect";
import { OssError, FileError, ValidationError, ConfigError } from "../domain/errors";
import type {
  OssConfig,
  OssCredentials,
  OssEnvironmentConfig,
  OssEnvironmentName,
  OssSyncSummary,
  OssStatusResult,
  OssListResult,
  ProjectConfig,
  SyncEntry,
  SyncManifest,
} from "../domain/models";
import { ConfigRepo, CONFIG_FILE } from "../ports/config-repository";
import type { ConfigRepository } from "../ports/config-repository";
import { makeBunManifestRepository, makeEmptyManifest } from "../adapters/bun-manifest-repository";
import { makeBunOssRepository } from "../adapters/bun-oss-repository";
import type { CredentialStore } from "../ports/credential-store";
import { CredentialStoreService } from "../ports/credential-store";
import type { OssRepository } from "../ports/oss-repository";
import type { ManifestRepository } from "../ports/manifest-repository";
import type { OssSetupInput } from "../ports/config-repository";
import path from "node:path";

// ─── Bun.secrets constants ───────────────────────────────────

export const DEFAULT_OSS_ENV = "default";

const OSS_SECRET_SERVICE = "fizzyx-oss";

export interface OssRuntimeAdapters {
  credentials?: CredentialStore;
  makeOssRepository: (config: OssEnvironmentConfig & OssCredentials) => OssRepository;
  makeManifestRepository: (rootDir: string) => ManifestRepository;
  collectLocalFiles: typeof collectLocalFiles;
  statFile: typeof statAbsoluteFile;
  hashFile: typeof hashFile;
  fileBody: (absolutePath: string) => Blob | string;
  now: () => Date;
  performanceNow: () => number;
}

export type OssRuntimeAdapterOverrides = Partial<OssRuntimeAdapters>;

const defaultOssRuntimeAdapters = (): OssRuntimeAdapters => ({
  makeOssRepository: makeBunOssRepository,
  makeManifestRepository: makeBunManifestRepository,
  collectLocalFiles,
  statFile: statAbsoluteFile,
  hashFile,
  fileBody: (absolutePath) => Bun.file(absolutePath),
  now: () => new Date(),
  performanceNow: () => performance.now(),
});

const makeOssRuntimeAdapters = (overrides?: OssRuntimeAdapterOverrides): OssRuntimeAdapters => ({
  ...defaultOssRuntimeAdapters(),
  ...overrides,
});

export const getOssSecretName = (config: ProjectConfig, env: OssEnvironmentName): string => {
  const projectKey = config.board
    ? `${config.account}-${config.board}`
    : `root-${Bun.hash(config.rootDir).toString(36).slice(0, 8)}`;
  return Bun.hash(`${projectKey}/${env}`).toString(36);
};

// ─── Public API ──────────────────────────────────────────────

export const ossInitBlank = (): Effect.Effect<boolean, FileError, ConfigRepository> =>
  Effect.gen(function* () {
    const configRepo = yield* ConfigRepo;
    const config = yield* configRepo
      .loadProjectConfigOptional()
      .pipe(Effect.catch(() => Effect.succeed(undefined)));

    if (config?.oss) return false;

    const configPath = config?.configPath ?? `${process.cwd()}/${CONFIG_FILE}`;

    yield* configRepo.setupOssConfig({
      env: "dev",
      config: {
        endpoint: "https://your-s3-endpoint.com",
        region: "your-region",
        bucket: "your-bucket",
      },
      sync: { localDir: "./public" },
      configPath,
    });

    yield* configRepo.setupOssConfig({
      env: "prod",
      config: {
        endpoint: "https://your-s3-endpoint.com",
        region: "your-region",
        bucket: "your-bucket",
      },
      sync: { localDir: "./public" },
      configPath,
    });
    return true;
  });

export const ossStoreCredentials = (
  env: OssEnvironmentName,
  accessKeyId: string,
  secretAccessKey: string,
  adapters?: Pick<OssRuntimeAdapters, "credentials">,
): Effect.Effect<void, OssError, ConfigRepository | CredentialStore> =>
  Effect.gen(function* () {
    const runtime = makeOssRuntimeAdapters(adapters);
    const configRepo = yield* ConfigRepo;
    const config = yield* configRepo
      .loadProjectConfigOptional()
      .pipe(Effect.catch(() => Effect.succeed(undefined)));
    const projectConfig: ProjectConfig = config || {
      apiUrl: "https://fizzyx.puffinstudio.cn",
      account: "1",
      configPath: `${process.cwd()}/${CONFIG_FILE}`,
      rootDir: process.cwd(),
    };
    const credentialStore = runtime.credentials ?? (yield* CredentialStoreService);
    yield* setStoredOssCredentials(
      projectConfig,
      env,
      { accessKeyId, secretAccessKey },
      credentialStore,
    ).pipe(
      Effect.mapError(
        (cause) => new OssError({ message: `Failed to store OSS credentials: ${cause.message}` }),
      ),
    );
  });

export const ossSetup = (
  input: OssSetupInput,
  adapters?: Pick<OssRuntimeAdapters, "credentials">,
): Effect.Effect<OssConfig, OssError | FileError, ConfigRepository | CredentialStore> =>
  Effect.gen(function* () {
    const runtime = makeOssRuntimeAdapters(adapters);
    const configRepo = yield* ConfigRepo;
    const config = yield* configRepo
      .loadProjectConfigOptional()
      .pipe(Effect.catch(() => Effect.succeed(undefined)));

    const projectConfig: ProjectConfig = config || {
      apiUrl: "https://fizzyx.puffinstudio.cn",
      account: "1",
      configPath: `${process.cwd()}/${CONFIG_FILE}`,
      rootDir: process.cwd(),
    };

    const envConfig = input.config;

    if (envConfig.accessKeyId && envConfig.secretAccessKey) {
      const creds: OssCredentials = {
        accessKeyId: envConfig.accessKeyId,
        secretAccessKey: envConfig.secretAccessKey,
      };
      const credentialStore = runtime.credentials ?? (yield* CredentialStoreService);
      yield* setStoredOssCredentials(projectConfig, input.env, creds, credentialStore).pipe(
        Effect.mapError(
          (cause) => new OssError({ message: `Failed to store OSS credentials: ${cause.message}` }),
        ),
      );
    }

    const ossConfig = yield* configRepo.setupOssConfig(input);
    return ossConfig;
  });

export const ossSync = (options: {
  env: OssEnvironmentName;
  full: boolean;
  verify?: boolean;
  adapters?: OssRuntimeAdapterOverrides;
  onProgress?: (info: {
    current: number;
    total: number;
    file: string;
    action: "checking" | "uploading" | "skipping" | "error";
  }) => void;
}): Effect.Effect<
  OssSyncSummary,
  ConfigError | FileError | OssError | ValidationError,
  ConfigRepository | CredentialStore
> =>
  Effect.gen(function* () {
    const runtime = makeOssRuntimeAdapters(options.adapters);
    const start = runtime.performanceNow();
    const configRepo = yield* ConfigRepo;
    const config = yield* configRepo.loadProjectConfig();
    const oss = yield* requireOssConfig(config);
    const envConfig = getOssEnvConfig(oss, options.env);
    const resolvedLocalDir = resolvePath(config.rootDir, oss.sync.localDir);
    const remotePrefix = oss.sync.remotePrefix ?? "";
    const concurrency = Math.max(1, oss.sync.concurrency || 1);

    const credentials = yield* resolveOssCredentials(
      config,
      options.env,
      envConfig,
      runtime.credentials,
    );

    const ossRepo = runtime.makeOssRepository({
      ...envConfig,
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    });
    const manifestRepo = runtime.makeManifestRepository(config.rootDir);

    const rawManifest = yield* options.full ? Effect.succeed(null) : manifestRepo.read();

    const manifest = rawManifest ?? makeEmptyManifest(resolvedLocalDir, remotePrefix);

    const localFiles = yield* runtime.collectLocalFiles(resolvedLocalDir);
    const allKeys = localFiles.map(({ relativePath }) =>
      [remotePrefix, relativePath].filter(Boolean).join("/"),
    );
    let completed = 0;

    const results = yield* Effect.forEach(
      localFiles,
      ({ absolutePath, relativePath }) =>
        Effect.gen(function* () {
          if (options.onProgress) {
            yield* Effect.sync(() =>
              options.onProgress!({
                current: Math.min(completed + 1, localFiles.length),
                total: localFiles.length,
                file: relativePath,
                action: "checking",
              }),
            );
          }

          const result = yield* syncFile(
            ossRepo,
            resolvedLocalDir,
            remotePrefix,
            manifest,
            absolutePath,
            relativePath,
            options.verify ?? false,
            runtime,
          );

          completed += 1;
          if (options.onProgress) {
            yield* Effect.sync(() =>
              options.onProgress!({
                current: completed,
                total: localFiles.length,
                file: relativePath,
                action:
                  result._tag === "uploaded"
                    ? "uploading"
                    : result._tag === "skipped"
                      ? "skipping"
                      : "error",
              }),
            );
          }

          return result;
        }),
      { concurrency },
    );

    const uploadedKeys = results.flatMap((result) =>
      result._tag === "uploaded" ? [result.key] : [],
    );
    const errors = results.flatMap((result) => (result._tag === "error" ? [result.error] : []));
    const uploaded = uploadedKeys.length;
    const skipped = results.filter((result) => result._tag === "skipped").length;

    manifest.lastSyncedAt = runtime.now().toISOString();
    yield* manifestRepo.write(manifest);

    const durationMs = Math.round(runtime.performanceNow() - start);

    return {
      env: options.env,
      endpoint: envConfig.endpoint,
      bucket: envConfig.bucket ?? "",
      remotePrefix,
      uploaded,
      skipped,
      uploadedKeys,
      allKeys,
      durationMs,
      errors,
    } satisfies OssSyncSummary;
  });

export const ossStatus = (options: {
  env: OssEnvironmentName;
  adapters?: Pick<OssRuntimeAdapters, "makeManifestRepository" | "collectLocalFiles" | "statFile">;
}): Effect.Effect<OssStatusResult, ConfigError | FileError | ValidationError, ConfigRepository> =>
  Effect.gen(function* () {
    const runtime = makeOssRuntimeAdapters(options.adapters);
    const configRepo = yield* ConfigRepo;
    const config = yield* configRepo.loadProjectConfig();
    const oss = yield* requireOssConfig(config);
    const resolvedLocalDir = resolvePath(config.rootDir, oss.sync.localDir);
    const manifestRepo = runtime.makeManifestRepository(config.rootDir);
    const manifest = yield* manifestRepo.read();

    const localFiles = yield* runtime.collectLocalFiles(resolvedLocalDir);
    const localRelPaths = new Set(localFiles.map((f) => f.relativePath));

    const pendingUploadFiles: string[] = [];
    if (manifest) {
      for (const { relativePath } of localFiles) {
        const entry = manifest.files[relativePath];
        if (!entry) {
          pendingUploadFiles.push(relativePath);
          continue;
        }
        const file = localFiles.find((f) => f.relativePath === relativePath);
        const stat = yield* runtime.statFile(file!.absolutePath);
        if (stat.mtimeMs !== entry.mtimeMs || stat.size !== entry.size) {
          pendingUploadFiles.push(relativePath);
        }
      }
    } else {
      pendingUploadFiles.push(...localFiles.map((file) => file.relativePath));
    }

    const pendingDeletionFiles: string[] = [];
    if (manifest) {
      for (const relPath of Object.keys(manifest.files)) {
        if (!localRelPaths.has(relPath)) {
          pendingDeletionFiles.push(relPath);
        }
      }
    }

    return {
      env: options.env,
      pendingUploads: pendingUploadFiles.length,
      pendingDeletions: pendingDeletionFiles.length,
      pendingUploadFiles: pendingUploadFiles.sort(),
      pendingDeletionFiles: pendingDeletionFiles.sort(),
      totalLocal: localFiles.length,
      manifestEntries: manifest ? Object.keys(manifest.files).length : 0,
      manifestPath: manifestRepo.path(),
    } satisfies OssStatusResult;
  });

export const ossList = (options: {
  env: OssEnvironmentName;
  prefix?: string;
  adapters?: Pick<OssRuntimeAdapters, "credentials" | "makeOssRepository">;
}): Effect.Effect<
  OssListResult,
  ConfigError | FileError | OssError | ValidationError,
  ConfigRepository | CredentialStore
> =>
  Effect.gen(function* () {
    const runtime = makeOssRuntimeAdapters(options.adapters);
    const configRepo = yield* ConfigRepo;
    const config = yield* configRepo.loadProjectConfig();
    const oss = yield* requireOssConfig(config);
    const envConfig = getOssEnvConfig(oss, options.env);
    const credentials = yield* resolveOssCredentials(
      config,
      options.env,
      envConfig,
      runtime.credentials,
    );
    const ossRepo = runtime.makeOssRepository({
      ...envConfig,
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
    });
    return yield* ossRepo.list({ prefix: options.prefix });
  });

// ─── Secrets helpers ─────────────────────────────────────────

const resolveOssCredentials = (
  config: ProjectConfig,
  env: OssEnvironmentName,
  envConfig: OssEnvironmentConfig,
  credentialStoreOverride?: CredentialStore,
): Effect.Effect<OssCredentials, OssError, CredentialStore> =>
  Effect.gen(function* () {
    const credentialStore = credentialStoreOverride ?? (yield* CredentialStoreService);
    const fromSecrets = yield* getStoredOssCredentials(config, env, credentialStore);
    if (fromSecrets) return fromSecrets;

    if (env !== DEFAULT_OSS_ENV) {
      const fallback = yield* getStoredOssCredentials(config, DEFAULT_OSS_ENV, credentialStore);
      if (fallback) return fallback;
    }

    const prefix = `OSS_${env.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}`;
    const envAk = process.env[`${prefix}_ACCESS_KEY_ID`];
    const envSk = process.env[`${prefix}_SECRET_ACCESS_KEY`];
    if (envAk && envSk)
      return { accessKeyId: envAk, secretAccessKey: envSk } satisfies OssCredentials;

    if (envConfig.accessKeyId && envConfig.secretAccessKey) {
      return {
        accessKeyId: envConfig.accessKeyId,
        secretAccessKey: envConfig.secretAccessKey,
      } satisfies OssCredentials;
    }

    return yield* new OssError({
      message: `No OSS credentials for ${env}. Store with: fizzyx oss setup [--env <name>]`,
    });
  });

const getStoredOssCredentials = (
  config: ProjectConfig,
  env: OssEnvironmentName,
  credentialStore: CredentialStore,
): Effect.Effect<OssCredentials | undefined, never> =>
  Effect.gen(function* () {
    const secretName = getOssSecretName(config, env);
    const raw = yield* credentialStore
      .get(OSS_SECRET_SERVICE, secretName)
      .pipe(Effect.catch(() => Effect.succeed(undefined)));
    if (!raw) return undefined;

    try {
      const parsed = JSON.parse(raw) as Record<string, string>;
      const accessKeyId = parsed.accessKeyId;
      const secretAccessKey = parsed.secretAccessKey;
      if (accessKeyId && secretAccessKey)
        return { accessKeyId, secretAccessKey } satisfies OssCredentials;
    } catch {
      // invalid JSON
    }

    return undefined;
  });

const setStoredOssCredentials = (
  config: ProjectConfig,
  env: OssEnvironmentName,
  credentials: OssCredentials,
  credentialStore: CredentialStore,
): Effect.Effect<void, FileError> =>
  credentialStore.set(
    OSS_SECRET_SERVICE,
    getOssSecretName(config, env),
    JSON.stringify(credentials),
  );

// ─── Internal helpers ────────────────────────────────────────

const requireOssConfig = (config: ProjectConfig): Effect.Effect<OssConfig, ValidationError> =>
  config.oss
    ? Effect.succeed(config.oss)
    : Effect.fail(new ValidationError({ message: "No OSS config found. Run: fizzyx oss setup" }));

const getOssEnvConfig = (oss: OssConfig, env: OssEnvironmentName): OssEnvironmentConfig => {
  const config = oss.environments[env];
  if (!config) throw new Error(`OSS environment "${env}" not found in config`);
  return config;
};

const resolvePath = (root: string, sub: string): string =>
  sub.startsWith("/") ? sub : `${root}/${sub}`;

const statFile = (
  file: ReturnType<typeof Bun.file>,
): Effect.Effect<{ mtimeMs: number; size: number }, FileError> =>
  Effect.tryPromise({
    try: () => file.stat(),
    catch: (cause) =>
      new FileError({
        message: `Failed to stat file: ${String(cause)}`,
        path: file.name,
      }),
  });

const statAbsoluteFile = (
  absolutePath: string,
): Effect.Effect<{ mtimeMs: number; size: number }, FileError> => statFile(Bun.file(absolutePath));

const hashFile = (absolutePath: string): Effect.Effect<string, FileError> =>
  Effect.tryPromise({
    try: async () => {
      const file = Bun.file(absolutePath);
      const buffer = await file.arrayBuffer();
      const hash = await crypto.subtle.digest("SHA-256", buffer);
      const hex = Array.from(new Uint8Array(hash))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      return hex;
    },
    catch: (cause) =>
      new FileError({
        message: `Failed to hash file: ${String(cause)}`,
        path: absolutePath,
      }),
  });

const collectLocalFiles = (
  localDir: string,
): Effect.Effect<ReadonlyArray<{ absolutePath: string; relativePath: string }>, FileError> =>
  Effect.tryPromise({
    try: async () => {
      const result: Array<{ absolutePath: string; relativePath: string }> = [];
      const fs = await import("node:fs/promises");

      async function walk(dir: string) {
        let entries: Array<{ name: string; isDirectory(): boolean; isFile(): boolean }>;
        try {
          entries = await fs.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          if (entry.isDirectory() && !entry.name.startsWith(".")) {
            await walk(fullPath);
          } else if (entry.isFile()) {
            result.push({
              absolutePath: fullPath,
              relativePath: path.relative(localDir, fullPath),
            });
          }
        }
      }

      await walk(localDir);
      return result;
    },
    catch: (cause) =>
      new FileError({
        message: `Failed to walk directory ${localDir}: ${String(cause)}`,
        path: localDir,
      }),
  });

type SyncFileResult =
  | { _tag: "uploaded"; key: string }
  | { _tag: "skipped" }
  | { _tag: "error"; error: string };

const syncFile = (
  ossRepo: OssRepository,
  localDir: string,
  remotePrefix: string,
  manifest: SyncManifest,
  absolutePath: string,
  relativePath: string,
  verify: boolean,
  runtime: Pick<OssRuntimeAdapters, "statFile" | "hashFile" | "fileBody">,
): Effect.Effect<SyncFileResult, never> =>
  Effect.gen(function* () {
    const existing = manifest.files[relativePath];
    const key = [remotePrefix, relativePath].filter(Boolean).join("/");

    const currentStat = yield* runtime.statFile(absolutePath);

    if (
      existing &&
      existing.mtimeMs === currentStat.mtimeMs &&
      existing.size === currentStat.size
    ) {
      if (!verify) return { _tag: "skipped" } satisfies SyncFileResult;
      const remoteExists = yield* ossRepo
        .exists(key)
        .pipe(Effect.catch(() => Effect.succeed(false)));
      if (remoteExists) return { _tag: "skipped" } satisfies SyncFileResult;
    }

    if (existing && existing.hash) {
      const currentHash = yield* runtime.hashFile(absolutePath);
      if (currentHash === existing.hash) {
        if (!verify) {
          manifest.files[relativePath] = {
            ...existing,
            mtimeMs: currentStat.mtimeMs,
            size: currentStat.size,
          };
          return { _tag: "skipped" } satisfies SyncFileResult;
        }
        const remoteExists = yield* ossRepo
          .exists(key)
          .pipe(Effect.catch(() => Effect.succeed(false)));
        if (remoteExists) {
          manifest.files[relativePath] = {
            ...existing,
            mtimeMs: currentStat.mtimeMs,
            size: currentStat.size,
          };
          return { _tag: "skipped" } satisfies SyncFileResult;
        }
      }
    }

    const currentHash = yield* runtime.hashFile(absolutePath);
    const body = runtime.fileBody(absolutePath);
    yield* ossRepo
      .write(key, body)
      .pipe(
        Effect.catch((err) =>
          Effect.fail(new FileError({ message: `Failed to upload ${key}: ${err.message}` })),
        ),
      );

    manifest.files[relativePath] = {
      mtimeMs: currentStat.mtimeMs,
      size: currentStat.size,
      hash: currentHash,
    } satisfies SyncEntry;

    return { _tag: "uploaded", key } satisfies SyncFileResult;
  }).pipe(
    Effect.catch((err) =>
      Effect.succeed({
        _tag: "error",
        error: err instanceof Error ? err.message : String(err),
      } as SyncFileResult),
    ),
  );
