import { createHash } from "node:crypto";
import type { EvidenceReference } from "@omi/contracts";
import type { RepositoryDatabase } from "@omi/repository-engine";

const databaseMarkers = [
  ["PostgreSQL", /\b(?:postgres(?:ql)?|@neondatabase\/serverless|pg)\b/i],
  ["SQLite", /\b(?:sqlite3?|better-sqlite3|node:sqlite)\b/i],
  ["MySQL", /\bmysql2?\b/i],
  ["MongoDB", /\b(?:mongodb|mongoose)\b/i],
  ["Redis", /\b(?:redis|ioredis)\b/i],
] as const;

interface DocumentRow {
  relativePath: string;
  contentHash: string;
  excerpt: string;
}

export function describeRepositoryLayout(
  database: RepositoryDatabase,
  repositoryIds: string[],
) {
  return repositoryIds
    .slice(0, 6)
    .flatMap((id) => {
      const repository = database.getRepository(id);
      const internal = database.getInternalRepositoryId(id);
      const snapshot = internal && database.getLatestSnapshotId(internal);
      if (!repository || !snapshot) return [];
      const top = database.listSnapshotEntries(snapshot, "", 21);
      const list = top.slice(0, 20).flatMap((entry, index) => {
        if (!entry.endsWith("/") || index >= 10) return [entry];
        const children = database.listSnapshotEntries(
          snapshot,
          entry.slice(0, -1),
          7,
        );
        return [
          entry,
          ...children.slice(0, 6).map((child) => "  " + child),
          ...(children.length > 6 ? ["  …"] : []),
        ];
      });
      if (!list.length) return [];
      return [
        `${repository.name} — indexed snapshot ${snapshot.slice(0, 8)}\n${list.join("\n")}${top.length > 20 ? "\n…" : ""}`,
      ];
    })
    .join("\n\n");
}

export function projectProfile(
  database: RepositoryDatabase,
  ids: string[],
  databaseOnly: boolean,
) {
  const db = database.getDb();
  const evidence: EvidenceReference[] = [];
  const summaries: string[] = [];
  for (const id of ids) {
    const repository = database.getRepository(id);
    const internalId = database.getInternalRepositoryId(id);
    const snapshot = internalId && database.getLatestSnapshot(internalId);
    if (!repository || !snapshot) continue;
    const rows = db
      .prepare(
        `
      SELECT relative_path AS relativePath,content_hash AS contentHash,excerpt
      FROM project_documents WHERE snapshot_id=?
      ORDER BY CASE WHEN lower(relative_path) LIKE 'readme%' THEN 0 WHEN relative_path='package.json' THEN 1 ELSE 2 END,
               length(relative_path),relative_path LIMIT 100
    `,
      )
      .all(snapshot.id) as unknown as DocumentRow[];
    const cite = (
      document: DocumentRow,
      snippet: string,
      explanation: string,
    ) => {
      if (
        evidence.length >= 30 ||
        evidence.some(
          (item) =>
            item.repositoryId === repository.repositoryId &&
            item.relativePath === document.relativePath,
        )
      )
        return;
      evidence.push({
        id: createHash("sha256")
          .update(snapshot.id + "\0" + document.relativePath)
          .digest("hex")
          .slice(0, 32),
        repositoryId: repository.repositoryId,
        snapshotId: snapshot.id,
        relativePath: document.relativePath,
        contentHash: document.contentHash,
        kind: "file",
        symbolId: null,
        symbolName: null,
        startLine: null,
        endLine: null,
        confidence: "verified",
        relationship: null,
        snippet: snippet.slice(0, 500),
        explanation,
      });
    };
    const readme = rows.find((row) =>
      /^readme(?:\.|$)/i.test(row.relativePath),
    );
    const manifest = rows.find((row) => row.relativePath === "package.json");
    const description = manifest && packageDescription(manifest.excerpt);
    const intro = readme?.excerpt
      .split(/\r?\n/)
      .find(
        (line) =>
          /^[\p{L}][^<]{30,700}$/u.test(line.trim()) && !/^https?:/i.test(line),
      )
      ?.trim();
    const purpose = description || intro;
    const databases = databaseMarkers.flatMap(([name, pattern]) => {
      for (const row of rows) {
        const config = /(?:compose\.ya?ml|schema\.prisma)$/i.test(
          row.relativePath,
        );
        const line = config
          ? row.excerpt
              .split(/\r?\n/)
              .find(
                (text) =>
                  /^\s*(?:image\s*:|provider\s*=)/i.test(text) &&
                  pattern.test(text),
              )
          : undefined;
        const dependency = row.relativePath.endsWith("package.json")
          ? packageDependencies(row.excerpt).find((item) => pattern.test(item))
          : undefined;
        if (line || dependency) {
          cite(
            row,
            line?.trim() ?? dependency!,
            `Indexed configuration or dependency references ${name}.`,
          );
          return [name];
        }
      }
      return [];
    });
    if (databaseOnly) {
      if (databases.length)
        summaries.push(
          `${repository.name} references ${databases.join(", ")} in indexed configuration or dependencies. This identifies repository dependencies and configuration, while the active deployment may differ.`,
        );
      continue;
    }
    if (description && manifest)
      cite(manifest, description, "Description in the root package manifest.");
    else if (intro && readme)
      cite(readme, intro, "Project introduction from the indexed README.");
    const modules = rows
      .filter((row) =>
        /^(?:apps|packages)\/[^/]+\/package\.json$/.test(row.relativePath),
      )
      .slice(0, 10);
    for (const row of modules.slice(0, 4))
      cite(row, row.relativePath, "Indexed workspace package.");
    const stack = snapshot.frameworks.length
      ? ` Indexed frameworks include ${snapshot.frameworks.join(", ")}.`
      : "";
    const structure = modules.length
      ? ` Workspace modules include ${modules.map((row) => row.relativePath.replace("/package.json", "")).join(", ")}.`
      : "";
    const scale = ` The index contains ${snapshot.stats.fileCount} source files and ${snapshot.stats.endpointCount} detected endpoints.`;
    const storage = databases.length
      ? ` Configuration or dependencies reference ${databases.join(", ")}.`
      : "";
    summaries.push(
      `${repository.name}: ${purpose ?? "The indexed metadata has no project description."}${stack}${structure}${scale}${storage}`,
    );
  }
  return { text: summaries.join("\n\n").slice(0, 7500), evidence };
}

function packageDescription(content: string): string | undefined {
  try {
    const data = JSON.parse(content);
    return typeof data?.description === "string"
      ? data.description.trim().slice(0, 500)
      : undefined;
  } catch {
    return undefined;
  }
}

function packageDependencies(content: string): string[] {
  try {
    const data = JSON.parse(content);
    return [
      ...Object.keys(data?.dependencies ?? {}),
      ...Object.keys(data?.devDependencies ?? {}),
    ];
  } catch {
    return [];
  }
}
