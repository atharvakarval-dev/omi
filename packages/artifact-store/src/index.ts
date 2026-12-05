import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  stat,
  unlink,
} from "node:fs/promises";
import { mkdirSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "audio/wav": ".wav",
  "audio/mpeg": ".mp3",
  "audio/ogg": ".ogg",
  "audio/webm": ".webm",
  "video/mp4": ".mp4",
};
export interface ArtifactMetadata {
  readonly sessionId: string;
  readonly capturedAt: string;
  readonly mimeType: keyof typeof MIME_EXTENSIONS;
  readonly source: "screen" | "microphone" | "system_audio" | "manual";
  readonly retentionUntil?: string;
}
export interface StoredArtifact extends ArtifactMetadata {
  readonly id: string;
  readonly sha256: string;
  readonly byteLength: number;
  readonly localPath: string;
  readonly createdAt: string;
}

/** Content-addressed local artifact storage with integrity checks and atomic writes. */
export class LocalArtifactStore {
  readonly rootPath: string;
  private readonly database: DatabaseSync;
  private storeQueue: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(
    rootPath: string,
    databasePath = resolve(rootPath, "artifacts.sqlite"),
    private readonly maxDiskBytes = 2 * 1024 * 1024 * 1024,
  ) {
    if (!Number.isSafeInteger(maxDiskBytes) || maxDiskBytes < 1)
      throw new Error("Artifact storage limit must be a positive byte count.");
    mkdirSync(dirname(resolve(databasePath)), { recursive: true });
    this.rootPath = resolve(rootPath, "objects");
    this.database = new DatabaseSync(databasePath);
    this.database.exec(
      "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
    );
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS artifacts(id TEXT PRIMARY KEY,sha256 TEXT NOT NULL,byte_length INTEGER NOT NULL,mime_type TEXT NOT NULL,session_id TEXT NOT NULL,captured_at TEXT NOT NULL,source TEXT NOT NULL,retention_until TEXT,relative_path TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(session_id,sha256))",
    );
    this.migrateContentAddressedArtifacts();
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS session_retention(session_id TEXT PRIMARY KEY,retention_days INTEGER NOT NULL CHECK(retention_days BETWEEN 0 AND 3650))",
    );
  }

  async store(
    bytes: Uint8Array,
    metadata: ArtifactMetadata,
  ): Promise<StoredArtifact> {
    const operation = this.storeQueue.then(() =>
      this.storeInternal(bytes, metadata),
    );
    this.storeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async storeInternal(
    bytes: Uint8Array,
    metadata: ArtifactMetadata,
  ): Promise<StoredArtifact> {
    this.assertOpen();
    if (!bytes.byteLength || bytes.byteLength > 100 * 1024 * 1024)
      throw new Error("Artifact must be between 1 byte and 100 MB.");
    if (!MIME_EXTENSIONS[metadata.mimeType])
      throw new Error("Artifact MIME type is not allowed.");
    if (!Number.isFinite(Date.parse(metadata.capturedAt)))
      throw new Error("Artifact capture timestamp is invalid.");
    const retention = this.database
      .prepare(
        "SELECT retention_days FROM session_retention WHERE session_id=?",
      )
      .get(metadata.sessionId) as { retention_days: number } | undefined;
    if (retention)
      metadata = {
        ...metadata,
        retentionUntil:
          retention.retention_days === 0
            ? undefined
            : new Date(
                Date.parse(metadata.capturedAt) +
                  retention.retention_days * 86400000,
              ).toISOString(),
      };
    validateSignature(bytes, metadata.mimeType);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const existing = this.getByHash(sha256, metadata.sessionId);
    if (existing) return existing;
    const sharedObject = this.getByHash(sha256);
    if (sharedObject) return this.addSessionReference(sharedObject, metadata);
    if ((await this.diskUsageBytes()) + bytes.byteLength > this.maxDiskBytes)
      throw new Error("Local artifact storage limit reached.");
    const extension = MIME_EXTENSIONS[metadata.mimeType];
    const relativePath = `${sha256.slice(0, 2)}${sep}${sha256}${extension}`;
    const finalPath = this.resolveWithinRoot(relativePath);
    await mkdir(dirname(finalPath), { recursive: true });
    const parentInfo = await lstat(dirname(finalPath));
    if (parentInfo.isSymbolicLink() || !parentInfo.isDirectory())
      throw new Error("Artifact directory must be a real directory.");
    const tempPath = `${finalPath}.${randomUUID()}.tmp`;
    const handle = await open(tempPath, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await rename(tempPath, finalPath);
    } catch (error) {
      await unlink(tempPath).catch(() => undefined);
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
        try {
          await stat(finalPath);
        } catch {
          throw error;
        }
      }
    }
    const row: StoredArtifact = {
      id: randomUUID(),
      sha256,
      byteLength: bytes.byteLength,
      ...metadata,
      localPath: finalPath,
      createdAt: new Date().toISOString(),
    };
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database
        .prepare(
          "INSERT OR IGNORE INTO artifacts(id,sha256,byte_length,mime_type,session_id,captured_at,source,retention_until,relative_path,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
        )
        .run(
          row.id,
          row.sha256,
          row.byteLength,
          row.mimeType,
          row.sessionId,
          row.capturedAt,
          row.source,
          row.retentionUntil ?? null,
          relativePath,
          row.createdAt,
        );
      const stored = this.getByHash(sha256, metadata.sessionId);
      this.database.exec("COMMIT");
      return stored!;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  get(id: string): StoredArtifact | undefined {
    this.assertOpen();
    const record = this.database
      .prepare("SELECT * FROM artifacts WHERE id=?")
      .get(id) as ArtifactRow | undefined;
    return record
      ? toArtifact(record, this.resolveWithinRoot(record.relative_path))
      : undefined;
  }

  list(sessionId?: string): readonly StoredArtifact[] {
    this.assertOpen();
    const rows = (sessionId
      ? this.database
          .prepare(
            "SELECT * FROM artifacts WHERE session_id=? ORDER BY captured_at",
          )
          .all(sessionId)
      : this.database
          .prepare("SELECT * FROM artifacts ORDER BY captured_at")
          .all()) as unknown as ArtifactRow[];
    return rows.map((row) =>
      toArtifact(row, this.resolveWithinRoot(row.relative_path)),
    );
  }

  async read(id: string): Promise<Uint8Array> {
    const artifact = this.get(id);
    if (!artifact) throw new Error("Artifact not found.");
    const data = await readFile(artifact.localPath);
    const hash = createHash("sha256").update(data).digest("hex");
    if (hash !== artifact.sha256)
      throw new Error("Artifact integrity check failed.");
    return data;
  }

  async delete(id: string): Promise<boolean> {
    const operation = this.storeQueue.then(() => this.deleteInternal(id));
    this.storeQueue = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async deleteInternal(id: string): Promise<boolean> {
    this.assertOpen();
    const record = this.database
      .prepare("SELECT * FROM artifacts WHERE id=?")
      .get(id) as ArtifactRow | undefined;
    if (!record) return false;
    const fullPath = this.resolveWithinRoot(record.relative_path);
    const references = Number(
      (
        this.database
          .prepare(
            "SELECT COUNT(*) AS count FROM artifacts WHERE relative_path=? AND id<>?",
          )
          .get(record.relative_path, id) as { count: number }
      ).count,
    );
    if (references === 0) {
      const info = await lstat(fullPath);
      if (info.isSymbolicLink() || !info.isFile())
        throw new Error("Artifact path is not a regular file.");
      await unlink(fullPath);
    }
    this.database.prepare("DELETE FROM artifacts WHERE id=?").run(id);
    return true;
  }

  async pruneExpired(now = new Date()): Promise<number> {
    const rows = this.database
      .prepare(
        "SELECT id FROM artifacts WHERE retention_until IS NOT NULL AND retention_until<=?",
      )
      .all(now.toISOString()) as { id: string }[];
    let deleted = 0;
    for (const row of rows) if (await this.delete(row.id)) deleted++;
    return deleted;
  }

  setSessionRetention(
    sessionId: string,
    retentionDays: number,
    now = new Date(),
  ): number {
    if (
      !sessionId ||
      !Number.isSafeInteger(retentionDays) ||
      retentionDays < 0 ||
      retentionDays > 3650
    )
      throw new Error("Retention must be between 0 and 3650 days.");
    const retentionUntil =
      retentionDays === 0
        ? null
        : new Date(now.getTime() + retentionDays * 86400000).toISOString();
    this.database
      .prepare(
        "INSERT INTO session_retention(session_id,retention_days) VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET retention_days=excluded.retention_days",
      )
      .run(sessionId, retentionDays);
    return Number(
      this.database
        .prepare("UPDATE artifacts SET retention_until=? WHERE session_id=?")
        .run(retentionUntil, sessionId).changes,
    );
  }

  clearSessionRetention(sessionId: string): void {
    this.database
      .prepare("DELETE FROM session_retention WHERE session_id=?")
      .run(sessionId);
  }

  getSessionRetention(sessionId: string, fallbackDays = 30): number {
    const row = this.database
      .prepare(
        "SELECT retention_days FROM session_retention WHERE session_id=?",
      )
      .get(sessionId) as { retention_days: number } | undefined;
    return row?.retention_days ?? fallbackDays;
  }

  async diskUsageBytes(): Promise<number> {
    const row = this.database
      .prepare(
        "SELECT COALESCE(SUM(byte_length),0) AS bytes FROM (SELECT MAX(byte_length) AS byte_length FROM artifacts GROUP BY sha256)",
      )
      .get() as { bytes: number };
    return Number(row.bytes);
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.database.close();
    }
  }
  private getByHash(
    hash: string,
    sessionId?: string,
  ): StoredArtifact | undefined {
    const row = this.database
      .prepare(
        sessionId
          ? "SELECT * FROM artifacts WHERE sha256=? AND session_id=?"
          : "SELECT * FROM artifacts WHERE sha256=? ORDER BY created_at LIMIT 1",
      )
      .get(...(sessionId ? [hash, sessionId] : [hash])) as
      ArtifactRow | undefined;
    return row
      ? toArtifact(row, this.resolveWithinRoot(row.relative_path))
      : undefined;
  }
  private addSessionReference(
    sharedObject: StoredArtifact,
    metadata: ArtifactMetadata,
  ): StoredArtifact {
    const artifact: StoredArtifact = {
      id: randomUUID(),
      sha256: sharedObject.sha256,
      byteLength: sharedObject.byteLength,
      ...metadata,
      localPath: sharedObject.localPath,
      createdAt: new Date().toISOString(),
    };
    this.database
      .prepare(
        "INSERT INTO artifacts(id,sha256,byte_length,mime_type,session_id,captured_at,source,retention_until,relative_path,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        artifact.id,
        artifact.sha256,
        artifact.byteLength,
        artifact.mimeType,
        artifact.sessionId,
        artifact.capturedAt,
        artifact.source,
        artifact.retentionUntil ?? null,
        this.relativeArtifactPath(artifact.localPath),
        artifact.createdAt,
      );
    return artifact;
  }
  private relativeArtifactPath(path: string): string {
    const rel = relative(this.rootPath, path);
    if (!rel || rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel))
      throw new Error("Artifact path escaped its storage root.");
    return rel;
  }
  private migrateContentAddressedArtifacts(): void {
    const indexes = this.database
      .prepare("PRAGMA index_list('artifacts')")
      .all() as { name: string; unique: number }[];
    const uniqueIndexes = indexes
      .filter((index) => index.unique)
      .map((index) =>
        (
          this.database
            .prepare(`PRAGMA index_info('${index.name.replaceAll("'", "''")}')`)
            .all() as { name: string | null }[]
        ).map((column) => column.name),
      );
    const hasOldGlobalUniqueness = uniqueIndexes.some(
      (columns) =>
        columns.length === 1 &&
        (columns[0] === "sha256" || columns[0] === "relative_path"),
    );
    if (!hasOldGlobalUniqueness) return;
    this.database.exec("BEGIN IMMEDIATE");
    try {
      this.database.exec(
        "CREATE TABLE artifacts_m6(id TEXT PRIMARY KEY,sha256 TEXT NOT NULL,byte_length INTEGER NOT NULL,mime_type TEXT NOT NULL,session_id TEXT NOT NULL,captured_at TEXT NOT NULL,source TEXT NOT NULL,retention_until TEXT,relative_path TEXT NOT NULL,created_at TEXT NOT NULL,UNIQUE(session_id,sha256)); INSERT INTO artifacts_m6 SELECT id,sha256,byte_length,mime_type,session_id,captured_at,source,retention_until,relative_path,created_at FROM artifacts; DROP TABLE artifacts; ALTER TABLE artifacts_m6 RENAME TO artifacts;",
      );
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
  private resolveWithinRoot(path: string): string {
    if (isAbsolute(path)) throw new Error("Artifact path must be relative.");
    const full = resolve(this.rootPath, path);
    const rel = relative(this.rootPath, full);
    if (!rel || rel.startsWith(`..${sep}`) || rel === "..")
      throw new Error("Artifact path escaped its storage root.");
    return full;
  }
  private assertOpen(): void {
    if (this.closed) throw new Error("Artifact store is closed.");
  }
}

interface ArtifactRow {
  id: string;
  sha256: string;
  byte_length: number;
  mime_type: keyof typeof MIME_EXTENSIONS;
  session_id: string;
  captured_at: string;
  source: ArtifactMetadata["source"];
  retention_until: string | null;
  relative_path: string;
  created_at: string;
}
function toArtifact(row: ArtifactRow, localPath: string): StoredArtifact {
  return {
    id: row.id,
    sha256: row.sha256,
    byteLength: row.byte_length,
    mimeType: row.mime_type,
    sessionId: row.session_id,
    capturedAt: row.captured_at,
    source: row.source,
    ...(row.retention_until ? { retentionUntil: row.retention_until } : {}),
    localPath,
    createdAt: row.created_at,
  };
}
function validateSignature(
  data: Uint8Array,
  mime: ArtifactMetadata["mimeType"],
): void {
  const ascii = (start: number, end: number) =>
    Buffer.from(data.slice(start, end)).toString("ascii");
  const valid =
    mime === "image/png"
      ? data.byteLength >= 24 &&
        Buffer.from(data.slice(0, 8)).equals(
          Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        ) &&
        ascii(12, 16) === "IHDR"
      : mime === "image/jpeg"
        ? data[0] === 255 && data[1] === 216 && data[2] === 255
        : mime === "audio/wav"
          ? ascii(0, 4) === "RIFF" && ascii(8, 12) === "WAVE"
          : mime === "audio/ogg"
            ? ascii(0, 4) === "OggS"
            : mime === "audio/webm"
              ? Buffer.from(data.slice(0, 4)).equals(
                  Buffer.from([26, 69, 223, 163]),
                )
              : mime === "video/mp4"
                ? ascii(4, 8) === "ftyp"
                : mime === "audio/mpeg"
                  ? ascii(0, 3) === "ID3" ||
                    (data[0] === 255 && (data[1] & 224) === 224)
                  : false;
  if (!valid)
    throw new Error("Artifact content does not match its declared MIME type.");
}
