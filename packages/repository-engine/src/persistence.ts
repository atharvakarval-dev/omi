import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { mkdirSync } from "node:fs";
import type {
  AnalyzedSourceFile,
  RepositorySnapshotMeta,
  RegisteredRepository,
  ProjectDocument,
} from "./types";
import type { Framework } from "./contracts";

export interface PreviousFileVersion {
  readonly fileId: string;
  readonly fileVersionId: string;
  readonly relativePath: string;
  readonly contentHash: string;
  readonly content: string;
  readonly language: string;
  readonly lineCount: number;
}
export interface SnapshotFileInput {
  readonly file: AnalyzedSourceFile;
  readonly reuseVersionId?: string;
  readonly renameFileId?: string;
}
export interface SnapshotWriteInput {
  readonly repositoryId: string;
  readonly snapshot: RepositorySnapshotMeta;
  readonly frameworks: readonly Framework[];
  readonly files: readonly SnapshotFileInput[];
  readonly projectDocuments?: readonly ProjectDocument[];
  readonly stats: {
    fileCount: number;
    symbolCount: number;
    dependencyCount: number;
    endpointCount: number;
    apiCallCount: number;
    excludedFileCount: number;
    reusedFileVersionCount: number;
  };
}
export interface SearchFileRow {
  readonly repositoryId: string;
  readonly snapshotId: string;
  readonly fileVersionId: string;
  readonly relativePath: string;
  readonly contentHash: string;
  readonly content: string;
  readonly language: string;
}

const SCHEMA_VERSION = 1;

export class RepositoryDatabase {
  readonly db: DatabaseSync;
  private closed = false;

  constructor(databasePath: string) {
    const path = resolve(databasePath);
    if (databasePath !== ":memory:")
      mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(databasePath);
    this.db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=NORMAL;",
    );
    this.migrate();
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS project_documents(snapshot_id TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE,relative_path TEXT NOT NULL,content_hash TEXT NOT NULL,excerpt TEXT NOT NULL,PRIMARY KEY(snapshot_id,relative_path))",
    );
  }

  private migrate(): void {
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
    );
    const current = this.db
      .prepare("SELECT MAX(version) AS version FROM schema_migrations")
      .get() as { version: number | null };
    if ((current.version ?? 0) >= SCHEMA_VERSION) return;
    const statements = [
      "CREATE TABLE repositories(id TEXT PRIMARY KEY, external_id TEXT UNIQUE, root_path TEXT NOT NULL UNIQUE, name TEXT NOT NULL, frameworks_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL)",
      "CREATE TABLE snapshots(id TEXT PRIMARY KEY, repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, branch TEXT, commit_sha TEXT, working_tree_hash TEXT NOT NULL, frameworks_json TEXT NOT NULL, stats_json TEXT NOT NULL, indexed_at TEXT NOT NULL, UNIQUE(repository_id,working_tree_hash))",
      "CREATE INDEX snapshots_repo_time_idx ON snapshots(repository_id,indexed_at DESC)",
      "CREATE TABLE files(id TEXT PRIMARY KEY, repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, current_path TEXT NOT NULL, created_at TEXT NOT NULL, deleted_at TEXT, UNIQUE(repository_id,current_path))",
      "CREATE TABLE file_versions(id TEXT PRIMARY KEY, file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, relative_path TEXT NOT NULL, content_hash TEXT NOT NULL, content TEXT NOT NULL, language TEXT NOT NULL, line_count INTEGER NOT NULL, created_at TEXT NOT NULL, UNIQUE(file_id,content_hash,relative_path))",
      "CREATE INDEX file_versions_hash_idx ON file_versions(file_id,content_hash)",
      "CREATE TABLE snapshot_files(snapshot_id TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE, file_version_id TEXT NOT NULL REFERENCES file_versions(id) ON DELETE CASCADE, relative_path TEXT NOT NULL, PRIMARY KEY(snapshot_id,relative_path))",
      "CREATE INDEX snapshot_files_version_idx ON snapshot_files(file_version_id)",
      "CREATE TABLE symbols(id TEXT PRIMARY KEY, repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, stable_key TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(repository_id,stable_key))",
      "CREATE TABLE symbol_versions(id TEXT PRIMARY KEY, snapshot_id TEXT NOT NULL REFERENCES snapshots(id) ON DELETE CASCADE, file_version_id TEXT NOT NULL REFERENCES file_versions(id) ON DELETE CASCADE, symbol_id TEXT NOT NULL REFERENCES symbols(id) ON DELETE CASCADE, name TEXT NOT NULL, qualified_name TEXT NOT NULL, kind TEXT NOT NULL, signature TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, exported INTEGER NOT NULL, UNIQUE(file_version_id,symbol_id))",
      "CREATE INDEX symbol_versions_name_idx ON symbol_versions(name,kind)",
      "CREATE TABLE dependencies(id TEXT PRIMARY KEY, file_version_id TEXT NOT NULL REFERENCES file_versions(id) ON DELETE CASCADE, specifier TEXT NOT NULL, target_relative_path TEXT, imported_names_json TEXT NOT NULL, dependency_kind TEXT NOT NULL, confidence TEXT NOT NULL)",
      "CREATE INDEX dependencies_target_idx ON dependencies(target_relative_path)",
      "CREATE TABLE endpoints(id TEXT PRIMARY KEY, file_version_id TEXT NOT NULL REFERENCES file_versions(id) ON DELETE CASCADE, method TEXT NOT NULL, path TEXT NOT NULL, handler_name TEXT NOT NULL, framework TEXT NOT NULL, confidence TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL)",
      "CREATE INDEX endpoints_match_idx ON endpoints(method,path)",
      "CREATE TABLE api_calls(id TEXT PRIMARY KEY, file_version_id TEXT NOT NULL REFERENCES file_versions(id) ON DELETE CASCADE, method TEXT NOT NULL, path TEXT NOT NULL, client_name TEXT NOT NULL, confidence TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL)",
      "CREATE INDEX api_calls_match_idx ON api_calls(method,path)",
      "CREATE TABLE relationships(id TEXT PRIMARY KEY, file_version_id TEXT NOT NULL REFERENCES file_versions(id) ON DELETE CASCADE, source_key TEXT NOT NULL, target_key TEXT, target_name TEXT NOT NULL, relation TEXT NOT NULL, confidence TEXT NOT NULL, relative_path TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL, evidence TEXT NOT NULL)",
      "CREATE INDEX relationships_target_idx ON relationships(target_name,relation)",
      "CREATE VIRTUAL TABLE source_fts USING fts5(file_version_id UNINDEXED,relative_path UNINDEXED,content,tokenize='porter unicode61')",
      "CREATE TABLE indexing_jobs(id TEXT PRIMARY KEY, repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, state TEXT NOT NULL CHECK(state IN ('indexing','ready','failed')), started_at TEXT NOT NULL, completed_at TEXT, error_message TEXT)",
      "INSERT INTO schema_migrations(version,applied_at) VALUES(" +
        SCHEMA_VERSION +
        ",datetime('now'))",
    ];
    this.transaction(() => {
      for (const statement of statements) this.db.exec(statement);
    });
  }

  transaction<T>(operation: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  registerRepository(
    rootPath: string,
    name: string,
    externalId?: string,
  ): RegisteredRepository {
    const existing = this.db
      .prepare(
        "SELECT id,external_id,root_path,name FROM repositories WHERE root_path=?",
      )
      .get(rootPath) as
      | {
          id: string;
          external_id: string | null;
          root_path: string;
          name: string;
        }
      | undefined;
    const id = existing?.id ?? randomUUID();
    if (
      existing?.external_id &&
      externalId &&
      existing.external_id !== externalId
    )
      throw new Error(
        "This local repository is already linked to a different remote repository.",
      );
    this.db
      .prepare(
        "INSERT INTO repositories(id,external_id,root_path,name,created_at) VALUES(?,?,?,?,?) ON CONFLICT(root_path) DO UPDATE SET external_id=COALESCE(excluded.external_id,repositories.external_id),name=excluded.name",
      )
      .run(
        id,
        externalId ?? existing?.external_id ?? null,
        rootPath,
        name,
        new Date().toISOString(),
      );
    return this.getRepository(id)!;
  }

  getRepository(identifier: string): RegisteredRepository | undefined {
    const row = this.db
      .prepare(
        "SELECT id,external_id,root_path,name FROM repositories WHERE id=? OR external_id=?",
      )
      .get(identifier, identifier) as
      | {
          id: string;
          external_id: string | null;
          root_path: string;
          name: string;
        }
      | undefined;
    if (!row) return undefined;
    const latest = this.db
      .prepare(
        "SELECT frameworks_json FROM snapshots WHERE repository_id=? ORDER BY indexed_at DESC LIMIT 1",
      )
      .get(row.id) as { frameworks_json: string } | undefined;
    return {
      repositoryId: row.external_id ?? row.id,
      externalRepositoryId: row.external_id,
      rootPath: row.root_path,
      name: row.name,
      frameworks: JSON.parse(latest?.frameworks_json ?? "[]") as Framework[],
    };
  }

  listRepositories(): RegisteredRepository[] {
    const rows = this.db
      .prepare(
        "SELECT id,external_id,root_path,name FROM repositories ORDER BY name COLLATE NOCASE",
      )
      .all() as unknown as {
      id: string;
      external_id: string | null;
      root_path: string;
      name: string;
    }[];
    return rows.map((row) => {
      const snapshot = this.getLatestSnapshot(row.id);
      return {
        repositoryId: row.external_id ?? row.id,
        externalRepositoryId: row.external_id,
        rootPath: row.root_path,
        name: row.name,
        frameworks: snapshot?.frameworks ?? [],
      };
    });
  }

  getInternalRepositoryId(identifier: string): string | undefined {
    return (
      this.db
        .prepare("SELECT id FROM repositories WHERE id=? OR external_id=?")
        .get(identifier, identifier) as { id: string } | undefined
    )?.id;
  }

  hasSnapshotFile(
    repositoryIdentifier: string,
    snapshotId: string,
    relativePath: string,
  ): boolean {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM snapshots s JOIN repositories r ON r.id=s.repository_id JOIN snapshot_files sf ON sf.snapshot_id=s.id WHERE (r.id=? OR r.external_id=?) AND s.id=? AND sf.relative_path=? LIMIT 1",
        )
        .get(
          repositoryIdentifier,
          repositoryIdentifier,
          snapshotId,
          relativePath,
        ),
    );
  }

  getSnapshotByHash(
    repositoryId: string,
    workingTreeHash: string,
  ):
    | {
        id: string;
        branch: string | null;
        commitSha: string | null;
        workingTreeHash: string;
        frameworks: Framework[];
        stats: SnapshotWriteInput["stats"];
        indexedAt: string;
      }
    | undefined {
    const row = this.db
      .prepare(
        "SELECT id,branch,commit_sha,working_tree_hash,frameworks_json,stats_json,indexed_at FROM snapshots WHERE repository_id=? AND working_tree_hash=?",
      )
      .get(repositoryId, workingTreeHash) as
      | {
          id: string;
          branch: string | null;
          commit_sha: string | null;
          working_tree_hash: string;
          frameworks_json: string;
          stats_json: string;
          indexed_at: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      branch: row.branch,
      commitSha: row.commit_sha,
      workingTreeHash: row.working_tree_hash,
      frameworks: JSON.parse(row.frameworks_json) as Framework[],
      stats: JSON.parse(row.stats_json) as SnapshotWriteInput["stats"],
      indexedAt: row.indexed_at,
    };
  }
  touchSnapshot(snapshotId: string, indexedAt: string): void {
    this.db
      .prepare("UPDATE snapshots SET indexed_at=? WHERE id=?")
      .run(indexedAt, snapshotId);
  }

  getLatestSnapshot(repositoryId: string):
    | {
        id: string;
        branch: string | null;
        commitSha: string | null;
        workingTreeHash: string;
        frameworks: Framework[];
        stats: SnapshotWriteInput["stats"];
        indexedAt: string;
      }
    | undefined {
    const row = this.db
      .prepare(
        "SELECT id,branch,commit_sha,working_tree_hash,frameworks_json,stats_json,indexed_at FROM snapshots WHERE repository_id=? ORDER BY indexed_at DESC LIMIT 1",
      )
      .get(repositoryId) as
      | {
          id: string;
          branch: string | null;
          commit_sha: string | null;
          working_tree_hash: string;
          frameworks_json: string;
          stats_json: string;
          indexed_at: string;
        }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      branch: row.branch,
      commitSha: row.commit_sha,
      workingTreeHash: row.working_tree_hash,
      frameworks: JSON.parse(row.frameworks_json) as Framework[],
      stats: JSON.parse(row.stats_json) as SnapshotWriteInput["stats"],
      indexedAt: row.indexed_at,
    };
  }
  getLatestSnapshotId(repositoryId: string): string | undefined {
    return (
      this.db
        .prepare(
          "SELECT id FROM snapshots WHERE repository_id=? ORDER BY indexed_at DESC LIMIT 1",
        )
        .get(repositoryId) as { id: string } | undefined
    )?.id;
  }

  listSnapshotEntries(
    snapshotId: string,
    directory: string,
    limit: number,
  ): string[] {
    const prefix = directory ? directory + "/" : "";
    const rows = this.db
      .prepare(
        `
      WITH paths AS (SELECT relative_path FROM snapshot_files WHERE snapshot_id=?
        UNION SELECT relative_path FROM project_documents WHERE snapshot_id=?),
      entries AS (SELECT substr(relative_path, length(?) + 1) AS suffix FROM paths
        WHERE substr(relative_path, 1, length(?))=?)
      SELECT DISTINCT CASE WHEN instr(suffix,'/')>0 THEN substr(suffix,1,instr(suffix,'/')) ELSE suffix END AS name
      FROM entries ORDER BY name LIMIT ?
    `,
      )
      .all(snapshotId, snapshotId, prefix, prefix, prefix, limit) as {
      name: string;
    }[];
    return rows.map((row) => row.name);
  }
  getDb(): DatabaseSync {
    return this.db;
  }

  getLatestFiles(repositoryId: string): PreviousFileVersion[] {
    const snapshotId = this.getLatestSnapshotId(repositoryId);
    if (!snapshotId) return [];
    return this.db
      .prepare(
        "SELECT f.id AS fileId,fv.id AS fileVersionId,sf.relative_path AS relativePath,fv.content_hash AS contentHash,fv.content,fv.language,fv.line_count AS lineCount FROM snapshot_files sf JOIN file_versions fv ON fv.id=sf.file_version_id JOIN files f ON f.id=fv.file_id WHERE sf.snapshot_id=?",
      )
      .all(snapshotId) as unknown as PreviousFileVersion[];
  }

  writeSnapshot(input: SnapshotWriteInput): void {
    this.transaction(() => {
      if (
        !this.db
          .prepare("SELECT id FROM repositories WHERE id=?")
          .get(input.repositoryId)
      )
        throw new Error("Repository must be registered before indexing.");
      this.db
        .prepare(
          "INSERT INTO snapshots(id,repository_id,branch,commit_sha,working_tree_hash,frameworks_json,stats_json,indexed_at) VALUES(?,?,?,?,?,?,?,?)",
        )
        .run(
          input.snapshot.snapshotId,
          input.repositoryId,
          input.snapshot.branch,
          input.snapshot.commitSha,
          input.snapshot.workingTreeHash,
          JSON.stringify(input.frameworks),
          JSON.stringify(input.stats),
          input.snapshot.indexedAt,
        );
      const writeDocument = this.db.prepare(
        "INSERT INTO project_documents(snapshot_id,relative_path,content_hash,excerpt) VALUES(?,?,?,?)",
      );
      for (const item of input.projectDocuments ?? [])
        writeDocument.run(
          input.snapshot.snapshotId,
          item.relativePath,
          item.contentHash,
          item.excerpt,
        );
      this.db
        .prepare("UPDATE files SET deleted_at=? WHERE repository_id=?")
        .run(input.snapshot.indexedAt, input.repositoryId);
      for (const item of input.files) {
        const file = item.file;
        let fileId = item.renameFileId;
        if (fileId) {
          this.db
            .prepare(
              "UPDATE files SET current_path=?,deleted_at=NULL WHERE id=?",
            )
            .run(file.relativePath, fileId);
        } else {
          const old = this.db
            .prepare(
              "SELECT id FROM files WHERE repository_id=? AND current_path=?",
            )
            .get(input.repositoryId, file.relativePath) as
            { id: string } | undefined;
          fileId = old?.id ?? randomUUID();
          this.db
            .prepare(
              "INSERT INTO files(id,repository_id,current_path,created_at,deleted_at) VALUES(?,?,?,?,NULL) ON CONFLICT(repository_id,current_path) DO UPDATE SET deleted_at=NULL",
            )
            .run(
              fileId,
              input.repositoryId,
              file.relativePath,
              input.snapshot.indexedAt,
            );
        }
        let versionId = item.reuseVersionId;
        if (!versionId) {
          const oldVersion = this.db
            .prepare(
              "SELECT id FROM file_versions WHERE file_id=? AND content_hash=? AND relative_path=?",
            )
            .get(fileId, file.contentHash, file.relativePath) as
            { id: string } | undefined;
          versionId = oldVersion?.id ?? randomUUID();
          if (!oldVersion) {
            this.db
              .prepare(
                "INSERT INTO file_versions(id,file_id,relative_path,content_hash,content,language,line_count,created_at) VALUES(?,?,?,?,?,?,?,?)",
              )
              .run(
                versionId,
                fileId,
                file.relativePath,
                file.contentHash,
                file.content,
                file.language,
                file.lineCount,
                input.snapshot.indexedAt,
              );
            this.persistAnalysis(
              input.repositoryId,
              input.snapshot.snapshotId,
              versionId,
              file,
            );
          }
        }
        this.db
          .prepare(
            "INSERT INTO snapshot_files(snapshot_id,file_version_id,relative_path) VALUES(?,?,?)",
          )
          .run(input.snapshot.snapshotId, versionId, file.relativePath);
      }
      const counts = this.db
        .prepare(
          "SELECT (SELECT COUNT(*) FROM symbol_versions sv JOIN snapshot_files sf ON sf.file_version_id=sv.file_version_id WHERE sf.snapshot_id=?) AS symbolCount,(SELECT COUNT(*) FROM dependencies d JOIN snapshot_files sf ON sf.file_version_id=d.file_version_id WHERE sf.snapshot_id=?) AS dependencyCount,(SELECT COUNT(*) FROM endpoints e JOIN snapshot_files sf ON sf.file_version_id=e.file_version_id WHERE sf.snapshot_id=?) AS endpointCount,(SELECT COUNT(*) FROM api_calls a JOIN snapshot_files sf ON sf.file_version_id=a.file_version_id WHERE sf.snapshot_id=?) AS apiCallCount",
        )
        .get(
          input.snapshot.snapshotId,
          input.snapshot.snapshotId,
          input.snapshot.snapshotId,
          input.snapshot.snapshotId,
        ) as {
        symbolCount: number;
        dependencyCount: number;
        endpointCount: number;
        apiCallCount: number;
      };
      const stats = { ...input.stats, ...counts };
      this.db
        .prepare("UPDATE snapshots SET stats_json=? WHERE id=?")
        .run(JSON.stringify(stats), input.snapshot.snapshotId);
    });
  }

  private persistAnalysis(
    repositoryId: string,
    snapshotId: string,
    fileVersionId: string,
    file: AnalyzedSourceFile,
  ): void {
    const insertSymbol = this.db.prepare(
      "INSERT INTO symbols(id,repository_id,stable_key,created_at) VALUES(?,?,?,?) ON CONFLICT(repository_id,stable_key) DO NOTHING",
    );
    const findSymbol = this.db.prepare(
      "SELECT id FROM symbols WHERE repository_id=? AND stable_key=?",
    );
    const insertSymbolVersion = this.db.prepare(
      "INSERT INTO symbol_versions(id,snapshot_id,file_version_id,symbol_id,name,qualified_name,kind,signature,start_line,end_line,exported) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    );
    for (const symbol of file.symbols) {
      const key = file.relativePath + "\0" + symbol.stableKey;
      insertSymbol.run(
        stableUuid(repositoryId + "\0" + key),
        repositoryId,
        key,
        new Date().toISOString(),
      );
      const symbolId = (findSymbol.get(repositoryId, key) as { id: string }).id;
      insertSymbolVersion.run(
        randomUUID(),
        snapshotId,
        fileVersionId,
        symbolId,
        symbol.name,
        symbol.qualifiedName,
        symbol.kind,
        symbol.signature,
        symbol.startLine,
        symbol.endLine,
        symbol.exported ? 1 : 0,
      );
    }
    const dep = this.db.prepare(
      "INSERT INTO dependencies(id,file_version_id,specifier,target_relative_path,imported_names_json,dependency_kind,confidence) VALUES(?,?,?,?,?,?,?)",
    );
    for (const item of file.dependencies)
      dep.run(
        randomUUID(),
        fileVersionId,
        item.specifier,
        item.targetRelativePath,
        JSON.stringify(item.importedNames),
        item.dependencyKind,
        item.confidence,
      );
    const endpoint = this.db.prepare(
      "INSERT INTO endpoints(id,file_version_id,method,path,handler_name,framework,confidence,start_line,end_line) VALUES(?,?,?,?,?,?,?,?,?)",
    );
    for (const item of file.endpoints)
      endpoint.run(
        randomUUID(),
        fileVersionId,
        item.method,
        item.path,
        item.handlerName,
        item.framework,
        item.confidence,
        item.startLine,
        item.endLine,
      );
    const call = this.db.prepare(
      "INSERT INTO api_calls(id,file_version_id,method,path,client_name,confidence,start_line,end_line) VALUES(?,?,?,?,?,?,?,?)",
    );
    for (const item of file.apiCalls)
      call.run(
        randomUUID(),
        fileVersionId,
        item.method,
        item.path,
        item.clientName,
        item.confidence,
        item.startLine,
        item.endLine,
      );
    const relation = this.db.prepare(
      "INSERT INTO relationships(id,file_version_id,source_key,target_key,target_name,relation,confidence,relative_path,start_line,end_line,evidence) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    );
    for (const item of file.relations)
      relation.run(
        randomUUID(),
        fileVersionId,
        item.sourceKey,
        item.targetKey,
        item.targetName,
        item.relation,
        item.confidence,
        item.relativePath,
        item.startLine,
        item.endLine,
        item.evidence,
      );
    this.db
      .prepare(
        "INSERT INTO source_fts(file_version_id,relative_path,content) VALUES(?,?,?)",
      )
      .run(fileVersionId, file.relativePath, file.content);
  }

  startJob(repositoryId: string): string {
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO indexing_jobs(id,repository_id,state,started_at) VALUES(?,?,'indexing',?)",
      )
      .run(id, repositoryId, new Date().toISOString());
    return id;
  }
  completeJob(
    jobId: string,
    state: "ready" | "failed",
    errorMessage?: string,
  ): void {
    this.db
      .prepare(
        "UPDATE indexing_jobs SET state=?,completed_at=?,error_message=? WHERE id=?",
      )
      .run(
        state,
        new Date().toISOString(),
        errorMessage?.slice(0, 1000) ?? null,
        jobId,
      );
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

function stableUuid(value: string): string {
  const bytes = createHash("sha256").update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return (
    hex.slice(0, 8) +
    "-" +
    hex.slice(8, 12) +
    "-" +
    hex.slice(12, 16) +
    "-" +
    hex.slice(16, 20) +
    "-" +
    hex.slice(20)
  );
}
