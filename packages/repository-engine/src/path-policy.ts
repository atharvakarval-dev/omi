import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath, stat } from "node:fs/promises";
import {
  basename,
  extname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";
import ignore, { type Ignore } from "ignore";
import type { RepositoryLanguage } from "./contracts";
import type {
  RepositoryManifest,
  ProjectDocument,
  RepositoryScan,
  SourceFileInput,
} from "./types";

const SOURCE_EXTENSIONS = new Map<string, RepositoryLanguage>([
  [".ts", "typescript"],
  [".tsx", "typescript"],
  [".mts", "typescript"],
  [".cts", "typescript"],
  [".js", "javascript"],
  [".jsx", "javascript"],
  [".mjs", "javascript"],
  [".cjs", "javascript"],
]);
const SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  ".omi",
  ".aws",
  ".ssh",
  ".terraform",
  ".serverless",
  "node_modules",
  "bower_components",
  "vendor",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  ".output",
  "generated",
  "__generated__",
  ".venv",
  "venv",
  "target",
  "out",
  "tmp",
  "temp",
]);
const SECRET_FILE =
  /(^|\/)(\.env($|\.)|\.npmrc$|\.pypirc$|credentials?(\.|$)|secrets?(\.|$)|id_rsa($|\.)|id_ed25519($|\.))/i;
const SECRET_EXTENSION =
  /\.(pem|key|crt|cer|cert|p12|pfx|keystore|jks|kdbx|sqlite|db|wasm|png|jpe?g|gif|webp|ico|pdf|zip|gz|br|woff2?|ttf|otf|mp[34]|wav|mp4|mov|exe|dll|so|dylib)$/i;
const GENERATED_FILE =
  /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|composer\.lock|Gemfile\.lock)$/i;
const MAX_FILE_BYTES = 1_500_000;
const MAX_TOTAL_BYTES = 250_000_000;
const MAX_SOURCE_FILES = 50_000;

interface IgnoreScope {
  readonly basePath: string;
  readonly matcher: Ignore;
}

function inside(basePath: string, candidate: string): boolean {
  const rel = relative(basePath, candidate);
  return (
    rel === "" ||
    (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel))
  );
}

async function readIgnoreScope(
  directory: string,
): Promise<IgnoreScope | undefined> {
  const matcher = ignore();
  let added = false;
  for (const name of [".gitignore", ".ignore"]) {
    try {
      const text = await readFile(resolve(directory, name), "utf8");
      matcher.add(text.split(/\r?\n/));
      added = true;
    } catch {
      /* No ignore file in this directory. */
    }
  }
  return added ? { basePath: directory, matcher } : undefined;
}

function isIgnored(path: string, scopes: readonly IgnoreScope[]): boolean {
  return scopes.some((scope) => {
    const rel = relative(scope.basePath, path).split(sep).join("/");
    return rel !== "" && scope.matcher.ignores(rel);
  });
}

function isExcluded(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  return (
    SECRET_FILE.test(normalized) ||
    SECRET_EXTENSION.test(normalized) ||
    GENERATED_FILE.test(normalized)
  );
}

export interface ScanOptions {
  readonly rootPath: string;
  readonly allowedRoots: readonly string[];
}

/** Scan only source text beneath an explicitly allowlisted, canonical repository root. */
export async function scanRepository(
  options: ScanOptions,
): Promise<RepositoryScan> {
  const suppliedRoot = resolve(options.rootPath);
  const rootStat = await lstat(suppliedRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error("Repository root must be a real directory, not a symlink.");
  }
  const rootPath = await realpath(suppliedRoot);
  const allowlist = await Promise.all(
    options.allowedRoots.map(async (item) => realpath(resolve(item))),
  );
  if (!allowlist.some((allowed) => inside(allowed, rootPath))) {
    throw new Error(
      "Repository root is outside the configured local allowlist.",
    );
  }

  const files: SourceFileInput[] = [];
  const manifests: RepositoryManifest[] = [];
  const projectDocuments: ProjectDocument[] = [];
  let excludedFileCount = 0;
  let totalBytes = 0;
  const rootRules = await readIgnoreScope(rootPath);
  const initialScopes = rootRules ? [rootRules] : [];

  const visit = async (
    directory: string,
    parentScopes: readonly IgnoreScope[],
  ): Promise<void> => {
    if (files.length >= MAX_SOURCE_FILES)
      throw new Error("Repository exceeds the source-file indexing limit.");
    const entries = await readdir(directory, { withFileTypes: true });
    const ownRules = await readIgnoreScope(directory);
    const scopes = ownRules ? [...parentScopes, ownRules] : parentScopes;
    for (const entry of entries) {
      if (files.length >= MAX_SOURCE_FILES)
        throw new Error("Repository exceeds the source-file indexing limit.");
      const absolute = resolve(directory, entry.name);
      if (entry.isSymbolicLink()) {
        excludedFileCount += 1;
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || isIgnored(absolute, scopes)) {
          excludedFileCount += 1;
          continue;
        }
        await visit(absolute, scopes);
        continue;
      }
      if (!entry.isFile()) continue;
      const relativePath = relative(rootPath, absolute).split(sep).join("/");
      if (isIgnored(absolute, scopes) || isExcluded(relativePath)) {
        excludedFileCount += 1;
        continue;
      }
      if (
        (entry.name === "package.json" ||
          /^tsconfig(?:\.[^/]+)?\.json$/.test(entry.name)) &&
        !isExcluded(relativePath)
      ) {
        try {
          if ((await stat(absolute)).size > MAX_FILE_BYTES) continue;
          const manifestBytes = await readFile(absolute);
          const manifest = JSON.parse(manifestBytes.toString("utf8")) as {
            dependencies?: Record<string, unknown>;
            devDependencies?: Record<string, unknown>;
            peerDependencies?: Record<string, unknown>;
          };
          manifests.push({
            path: relativePath,
            contentHash: createHash("sha256")
              .update(manifestBytes)
              .digest("hex"),
            dependencies: [
              ...new Set([
                ...Object.keys(manifest.dependencies ?? {}),
                ...Object.keys(manifest.devDependencies ?? {}),
                ...Object.keys(manifest.peerDependencies ?? {}),
              ]),
            ].sort(),
          });
        } catch {
          /* Malformed package metadata is not a reason to stop indexing source. */
        }
      }
      if (
        (/^(?:readme(?:\.[^/]+)?|architecture\.md|package\.json|schema\.prisma|(?:docker-)?compose\.ya?ml|pyproject\.toml|requirements\.txt|cargo\.toml|go\.mod|pom\.xml|build\.gradle(?:\.kts)?)$/i.test(
          entry.name,
        ) ||
          /\.(?:py|rs|go|java|kt|cs|swift|rb|c|cpp|h)$/i.test(entry.name)) &&
        relativePath.split("/").length <= 5 &&
        projectDocuments.length < 512 &&
        (await stat(absolute)).size <= 128_000
      ) {
        const bytes = await readFile(absolute);
        if (!bytes.includes(0))
          projectDocuments.push({
            relativePath,
            contentHash: createHash("sha256").update(bytes).digest("hex"),
            excerpt: bytes.toString("utf8").slice(0, 8000),
          });
      }
      const language = SOURCE_EXTENSIONS.get(extname(entry.name).toLowerCase());
      if (!language) continue;
      const info = await stat(absolute);
      if (info.size > MAX_FILE_BYTES) {
        excludedFileCount += 1;
        continue;
      }
      totalBytes += info.size;
      if (totalBytes > MAX_TOTAL_BYTES)
        throw new Error("Repository exceeds the 250 MB source-index limit.");
      const bytes = await readFile(absolute);
      if (bytes.includes(0)) {
        excludedFileCount += 1;
        continue;
      }
      const content = bytes.toString("utf8");
      files.push({
        relativePath,
        absolutePath: absolute,
        content,
        contentHash: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.length,
        language,
        lineCount:
          content.length === 0 ? 0 : content.split(/\r\n|\r|\n/).length,
      });
    }
  };
  await visit(rootPath, initialScopes);
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  manifests.sort((a, b) => a.path.localeCompare(b.path));
  return { rootPath, files, manifests, projectDocuments, excludedFileCount };
}

export async function validateRepositoryPath(
  rootPath: string,
  allowedRoots: readonly string[],
): Promise<string> {
  const candidate = resolve(rootPath);
  const info = await lstat(candidate);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error("Repository root must be a real directory.");
  const canonical = await realpath(candidate);
  const roots = await Promise.all(
    allowedRoots.map(async (root) => realpath(resolve(root))),
  );
  if (!roots.some((root) => inside(root, canonical)))
    throw new Error(
      "Repository root is outside the configured local allowlist.",
    );
  return canonical;
}

export function isSafeRelativePath(value: string): boolean {
  if (
    !value ||
    value.includes("\0") ||
    isAbsolute(value) ||
    /^[a-zA-Z]:/.test(value)
  )
    return false;
  const normalized = value.replace(/\\/g, "/");
  return normalized.split("/").every((part) => part !== ".." && part !== ".");
}

export function defaultRepositoryName(rootPath: string): string {
  return basename(resolve(rootPath));
}
