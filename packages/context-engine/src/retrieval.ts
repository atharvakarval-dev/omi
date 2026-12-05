import { RepositoryRetrievalRequestSchema, RepositoryRetrievalResponseSchema, type RepositoryEvidence, type RepositoryRetrievalResponse } from "@omi/repository-engine";
import type { RepositoryDatabase } from "@omi/repository-engine";

type Row = Record<string, unknown>;

/** Local-only retrieval. Results contain evidence pointers and metadata, never source contents. */
export class ContextEngine {
  constructor(private readonly database: RepositoryDatabase) {}

  retrieve(input: { schemaVersion: "1.0"; query: string; repositoryIds: string[]; snapshotId?: string; kinds?: Array<RepositoryEvidence["kind"]>; limit?: number }): RepositoryRetrievalResponse {
    const request = RepositoryRetrievalRequestSchema.parse(input);
    const matches = new Map<string, RepositoryEvidence>();
    const kinds = new Set(request.kinds ?? ["file", "symbol", "endpoint", "api-call", "relationship"]);
    const wantedIds = request.repositoryIds;

    const add = (row: Row, kind: RepositoryEvidence["kind"], evidence: string, score: number, confidence?: "verified" | "inferred", relation?: string) => {
      const repo = str(row.repositoryId); const snapshot = str(row.snapshotId); const path = str(row.relativePath);
      if (!wantedIds.includes(repo) || (request.snapshotId && snapshot !== request.snapshotId)) return;
      const symbolId = nullableStr(row.symbolId); const startLine = nullableNum(row.startLine); const endLine = nullableNum(row.endLine);
      const key = [repo, snapshot, path, kind, symbolId ?? startLine ?? ""].join("\0");
      const item: RepositoryEvidence = { repositoryId: repo, snapshotId: snapshot, relativePath: path, contentHash: str(row.contentHash), symbolId, symbolName: nullableStr(row.symbolName), kind, startLine, endLine, confidence: confidence ?? "verified", relation: relation ?? null, score, evidence: evidence.slice(0, 1000) };
      const previous = matches.get(key); if (!previous || previous.score < item.score) matches.set(key, item);
    };

    const current = this.database.getDb();
    const placeholders = wantedIds.map(() => "?").join(",");
    const snapshotFilter = request.snapshotId ? "AND s.id=?" : "";
    const queryArgs = request.snapshotId ? [...wantedIds, request.snapshotId] : wantedIds;
    const base = `SELECT COALESCE(r.external_id,r.id) AS repositoryId,s.id AS snapshotId,sf.relative_path AS relativePath,fv.content_hash AS contentHash,fv.id AS fileVersionId FROM snapshots s JOIN repositories r ON r.id=s.repository_id JOIN snapshot_files sf ON sf.snapshot_id=s.id JOIN file_versions fv ON fv.id=sf.file_version_id WHERE COALESCE(r.external_id,r.id) IN (${placeholders}) ${snapshotFilter}`;
    const rows = current.prepare(base).all(...queryArgs) as Row[];
    const query = request.query;
    const normalized = query.toLowerCase().replace(/\\/g, "/");

    if (kinds.has("file")) for (const row of rows) {
      const path = str(row.relativePath); const fileName = path.split("/").pop() ?? path;
      const exact = path.toLowerCase() === normalized || fileName.toLowerCase() === normalized;
      if (exact || path.toLowerCase().includes(normalized)) add(row, "file", exact ? "Exact file path match." : "File path contains the query.", exact ? 1 : 0.65);
    }

    if (kinds.has("symbol")) {
      const symbolRows = current.prepare(`SELECT q.repositoryId,q.snapshotId,q.relativePath,q.contentHash,sv.symbol_id AS symbolId,sv.name AS symbolName,sv.start_line AS startLine,sv.end_line AS endLine,sv.kind,sv.qualified_name FROM (${base}) q JOIN symbol_versions sv ON sv.file_version_id=q.fileVersionId`).all(...queryArgs) as Row[];
      for (const row of symbolRows) {
        const name = str(row.symbolName); const qualified = str(row.qualified_name); const exact = name.toLowerCase() === normalized || qualified.toLowerCase() === normalized;
        if (exact || name.toLowerCase().includes(normalized) || qualified.toLowerCase().includes(normalized)) add(row, "symbol", `${str(row.kind)} ${qualified}`, exact ? 1 : 0.72);
      }
    }

    if (kinds.has("endpoint")) {
      const endpointRows = current.prepare(`SELECT q.*,e.method,e.path,e.handler_name AS symbolName,e.start_line AS startLine,e.end_line AS endLine,e.confidence,e.framework FROM (${base}) q JOIN endpoints e ON e.file_version_id=q.fileVersionId`).all(...queryArgs) as Row[];
      for (const row of endpointRows) {
        const label = `${str(row.method)} ${str(row.path)}`; if (label.toLowerCase().includes(normalized) || normalized.includes(str(row.path).toLowerCase())) add(row, "endpoint", `${label} handled by ${str(row.symbolName)} (${str(row.framework)}).`, 0.85, str(row.confidence) as "verified" | "inferred", "handles");
      }
    }

    if (kinds.has("api-call")) {
      const apiRows = current.prepare(`SELECT q.*,a.method,a.path,a.client_name AS symbolName,a.start_line AS startLine,a.end_line AS endLine,a.confidence FROM (${base}) q JOIN api_calls a ON a.file_version_id=q.fileVersionId`).all(...queryArgs) as Row[];
      for (const row of apiRows) {
        const label = `${str(row.method)} ${str(row.path)}`; if (label.toLowerCase().includes(normalized) || normalized.includes(str(row.path).toLowerCase())) add(row, "api-call", `${label} called by ${str(row.symbolName)}.`, 0.82, str(row.confidence) as "verified" | "inferred", "calls-api");
      }
    }

    if (kinds.has("relationship")) {
      const relRows = current.prepare(`SELECT q.*,x.target_name AS symbolName,x.start_line AS startLine,x.end_line AS endLine,x.confidence,x.relation,x.evidence FROM (${base}) q JOIN relationships x ON x.file_version_id=q.fileVersionId WHERE lower(x.target_name) LIKE ? OR lower(x.relation) LIKE ?`).all(...queryArgs, `%${normalized}%`, `%${normalized}%`) as Row[];
      for (const row of relRows) add(row, "relationship", str(row.evidence), str(row.confidence) === "verified" ? 0.78 : 0.55, str(row.confidence) as "verified" | "inferred", str(row.relation));
    }

    // FTS5 lexical retrieval is local and returns paths/evidence only.
    try {
      const tokens = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
      if (tokens.length) {
        const match = tokens.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
        const fts = current.prepare(`SELECT q.*,bm25(source_fts) AS rank FROM source_fts JOIN (${base}) q ON q.fileVersionId=source_fts.file_version_id WHERE source_fts MATCH ? ORDER BY rank LIMIT 100`).all(...queryArgs, match) as Row[];
        for (const row of fts) add(row, "file", "Local full-text source match.", Math.min(0.7, 0.45 + Math.abs(num(row.rank)) / 1000));
      }
    } catch { /* Invalid FTS query syntax should not break exact/symbol retrieval. */ }

    const result = [...matches.values()].sort((a,b) => b.score - a.score || a.relativePath.localeCompare(b.relativePath)).slice(0, request.limit);
    return RepositoryRetrievalResponseSchema.parse({ schemaVersion: "1.0", query, matches: result });
  }
}

function str(value: unknown): string { return String(value ?? ""); }
function nullableStr(value: unknown): string | null { return value == null ? null : String(value); }
function nullableNum(value: unknown): number | null { return value == null ? null : Number(value); }
function num(value: unknown): number { return Number(value ?? 0); }
