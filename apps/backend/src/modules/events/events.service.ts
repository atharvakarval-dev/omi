import { createHash } from "node:crypto";
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import type { EngineeringEvent } from "@omi/contracts";
import type { RepositoryIndexReport } from "@omi/contracts";
import type { Pool, PoolClient } from "pg";
import { POSTGRES_POOL } from "../../database/database.module";
import type { InstallationPrincipal } from "../auth/installation-auth.guard";

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, stableValue(item)]),
    );
  }
  return value;
}
function eventHash(event: EngineeringEvent): string {
  return createHash("sha256")
    .update(JSON.stringify(stableValue(event)))
    .digest("hex");
}
async function withTenant<T>(
  pool: Pool,
  tenantId: string,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('omi.tenant_id', $1, true)", [
      tenantId,
    ]);
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

@Injectable()
export class EventsService {
  constructor(@Inject(POSTGRES_POOL) private readonly pool: Pool) {}

  async createMeeting(principal: InstallationPrincipal, title: string) {
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const result = await client.query(
        `INSERT INTO meetings (id, tenant_id, workspace_id, title)
         SELECT gen_random_uuid(), $1, id, $3 FROM workspaces
          WHERE id = $2 AND tenant_id = $1
         RETURNING id, tenant_id AS "tenantId", workspace_id AS "workspaceId", title, status, started_at AS "startedAt"`,
        [principal.tenantId, principal.workspaceId, title],
      );
      if (!result.rowCount) throw new NotFoundException("Workspace not found");
      return result.rows[0];
    });
  }

  async stopMeeting(principal: InstallationPrincipal, meetingId: string) {
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const result = await client.query(
        'UPDATE meetings SET status = \'stopped\', ended_at = COALESCE(ended_at, now()) WHERE id = $1 AND tenant_id = $2 AND workspace_id = $3 RETURNING id, title, status, started_at AS "startedAt", ended_at AS "endedAt"',
        [meetingId, principal.tenantId, principal.workspaceId],
      );
      if (!result.rowCount)
        throw new NotFoundException("Meeting session not found");
      return result.rows[0];
    });
  }
  async listMeetings(principal: InstallationPrincipal) {
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, workspace_id AS "workspaceId", title, status, started_at AS "startedAt", ended_at AS "endedAt"
           FROM meetings WHERE tenant_id = $1 AND workspace_id = $2
          ORDER BY started_at DESC LIMIT 100`,
        [principal.tenantId, principal.workspaceId],
      );
      return { meetings: result.rows };
    });
  }

  async connectRepository(
    principal: InstallationPrincipal,
    input: { name: string; remoteUrl?: string; defaultBranch?: string },
  ) {
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const result = await client.query(
        `INSERT INTO repositories (tenant_id, workspace_id, name, remote_url, default_branch)
         SELECT $1, id, $3, $4, $5 FROM workspaces WHERE id = $2 AND tenant_id = $1
         ON CONFLICT (tenant_id, workspace_id, name)
         DO UPDATE SET remote_url = COALESCE(EXCLUDED.remote_url, repositories.remote_url),
                       default_branch = COALESCE(EXCLUDED.default_branch, repositories.default_branch)
         RETURNING id, workspace_id AS "workspaceId", name, remote_url AS "remoteUrl",
                   default_branch AS "defaultBranch", created_at AS "createdAt"`,
        [
          principal.tenantId,
          principal.workspaceId,
          input.name,
          input.remoteUrl ?? null,
          input.defaultBranch ?? null,
        ],
      );
      if (!result.rowCount) throw new NotFoundException("Workspace not found");
      return result.rows[0];
    });
  }

  async listRepositories(principal: InstallationPrincipal) {
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id, workspace_id AS "workspaceId", name, remote_url AS "remoteUrl",
                default_branch AS "defaultBranch", created_at AS "createdAt"
           FROM repositories WHERE tenant_id = $1 AND workspace_id = $2 ORDER BY name LIMIT 500`,
        [principal.tenantId, principal.workspaceId],
      );
      return { repositories: result.rows };
    });
  }

  async reportRepositorySnapshot(
    principal: InstallationPrincipal,
    repositoryId: string,
    report: RepositoryIndexReport,
  ) {
    if (report.repositoryId !== repositoryId)
      throw new ForbiddenException(
        "Snapshot repository does not match the URL.",
      );
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const result = await client.query(
        `INSERT INTO repository_snapshots(id,tenant_id,workspace_id,repository_id,branch,commit_sha,indexed_file_count,working_tree_hash,frameworks,indexed_symbol_count,indexed_dependency_count,indexed_endpoint_count,indexed_api_call_count,created_at)
         SELECT $1,$2,$3,r.id,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13
           FROM repositories r WHERE r.id=$14 AND r.tenant_id=$2 AND r.workspace_id=$3
         ON CONFLICT (tenant_id,repository_id,working_tree_hash) WHERE working_tree_hash IS NOT NULL
         DO UPDATE SET branch=EXCLUDED.branch,commit_sha=EXCLUDED.commit_sha,indexed_file_count=EXCLUDED.indexed_file_count,frameworks=EXCLUDED.frameworks,indexed_symbol_count=EXCLUDED.indexed_symbol_count,indexed_dependency_count=EXCLUDED.indexed_dependency_count,indexed_endpoint_count=EXCLUDED.indexed_endpoint_count,indexed_api_call_count=EXCLUDED.indexed_api_call_count,created_at=EXCLUDED.created_at
         RETURNING id,repository_id AS "repositoryId",branch,commit_sha AS "commitSha",working_tree_hash AS "workingTreeHash",frameworks,indexed_file_count AS "fileCount",indexed_symbol_count AS "symbolCount",indexed_dependency_count AS "dependencyCount",indexed_endpoint_count AS "endpointCount",indexed_api_call_count AS "apiCallCount",created_at AS "indexedAt"`,
        [
          report.snapshotId,
          principal.tenantId,
          principal.workspaceId,
          report.branch,
          report.commitSha,
          report.stats.fileCount,
          report.workingTreeHash,
          JSON.stringify(report.frameworks),
          report.stats.symbolCount,
          report.stats.dependencyCount,
          report.stats.endpointCount,
          report.stats.apiCallCount,
          report.indexedAt,
          repositoryId,
        ],
      );
      if (!result.rowCount)
        throw new NotFoundException(
          "Repository was not found in this workspace.",
        );
      return result.rows[0];
    });
  }

  async getLatestRepositorySnapshot(
    principal: InstallationPrincipal,
    repositoryId: string,
  ) {
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const result = await client.query(
        `SELECT id,repository_id AS "repositoryId",branch,commit_sha AS "commitSha",working_tree_hash AS "workingTreeHash",frameworks,indexed_file_count AS "fileCount",indexed_symbol_count AS "symbolCount",indexed_dependency_count AS "dependencyCount",indexed_endpoint_count AS "endpointCount",indexed_api_call_count AS "apiCallCount",created_at AS "indexedAt" FROM repository_snapshots WHERE tenant_id=$1 AND workspace_id=$2 AND repository_id=$3 ORDER BY created_at DESC LIMIT 1`,
        [principal.tenantId, principal.workspaceId, repositoryId],
      );
      if (!result.rowCount)
        throw new NotFoundException("Repository snapshot not found.");
      return result.rows[0];
    });
  }

  async ingest(principal: InstallationPrincipal, event: EngineeringEvent) {
    if (event.workspaceId !== principal.workspaceId)
      throw new ForbiddenException("Workspace is outside this installation");
    const hash = eventHash(event);
    return withTenant(this.pool, principal.tenantId, async (client) => {
      const session = await client.query<{ id: string; status: string }>(
        "SELECT id, status FROM meetings WHERE id = $1 AND tenant_id = $2 AND workspace_id = $3",
        [event.sessionId, principal.tenantId, principal.workspaceId],
      );
      if (!session.rowCount)
        throw new NotFoundException(
          "Meeting session must be created before sending events",
        );
      if (session.rows[0].status !== "capturing")
        throw new ConflictException(
          "Meeting session is no longer capturing events",
        );
      if (event.repositoryContext) {
        const repository = await client.query(
          "SELECT id FROM repositories WHERE id = $1 AND tenant_id = $2 AND workspace_id = $3",
          [
            event.repositoryContext.repositoryId,
            principal.tenantId,
            principal.workspaceId,
          ],
        );
        if (!repository.rowCount)
          throw new NotFoundException(
            "Repository context was not found in this workspace",
          );
      }

      const artifactId = "artifactId" in event ? event.artifactId : null;
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO capture_events
          (event_id, installation_id, tenant_id, workspace_id, session_id, source, event_type,
           schema_version, sequence, occurred_at, repository_context, artifact_id, payload, event_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13::jsonb,$14)
         ON CONFLICT (installation_id, event_id) DO NOTHING
         RETURNING id`,
        [
          event.id,
          principal.installationId,
          principal.tenantId,
          principal.workspaceId,
          event.sessionId,
          event.source,
          event.type,
          event.schemaVersion,
          event.sequence,
          event.occurredAt,
          JSON.stringify(event.repositoryContext ?? null),
          artifactId,
          JSON.stringify(event.payload),
          hash,
        ],
      );

      if (!inserted.rowCount) {
        const existing = await client.query<{ id: string; event_hash: string }>(
          "SELECT id, event_hash FROM capture_events WHERE installation_id = $1 AND event_id = $2",
          [principal.installationId, event.id],
        );
        if (!existing.rowCount || existing.rows[0].event_hash !== hash) {
          throw new ConflictException(
            "Event ID was already used for a different payload",
          );
        }
        return {
          eventId: event.id,
          accepted: true,
          duplicate: true,
          receivedAt: new Date().toISOString(),
        };
      }

      await client.query(
        `INSERT INTO outbox_messages (installation_id, tenant_id, capture_event_id, event_id, topic)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (installation_id, event_id, topic) DO NOTHING`,
        [
          principal.installationId,
          principal.tenantId,
          inserted.rows[0].id,
          event.id,
          event.type,
        ],
      );
      return {
        eventId: event.id,
        accepted: true,
        duplicate: false,
        receivedAt: new Date().toISOString(),
      };
    });
  }
}
