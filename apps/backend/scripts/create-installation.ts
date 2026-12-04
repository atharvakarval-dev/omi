import "dotenv/config";
import { createHash, randomBytes } from "node:crypto";
import { Pool } from "pg";
import { getConfig } from "../src/config";

async function main(): Promise<void> {
  const [
    tenantName = "Personal",
    workspaceName = "Default workspace",
    installationName = "Omi local agent",
  ] = process.argv.slice(2);
  const config = getConfig();
  const pool = new Pool({
    connectionString: config.DATABASE_URL,
    connectionTimeoutMillis: 5_000,
  });
  const token = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const tenant = await client.query<{ id: string }>(
      "INSERT INTO tenants (name) VALUES ($1) RETURNING id",
      [tenantName],
    );
    const tenantId = tenant.rows[0].id;
    await client.query("SELECT set_config('omi.tenant_id', $1, true)", [
      tenantId,
    ]);
    const workspace = await client.query<{ id: string }>(
      "INSERT INTO workspaces (tenant_id, name) VALUES ($1, $2) RETURNING id",
      [tenantId, workspaceName],
    );
    await client.query(
      "INSERT INTO installations (tenant_id, workspace_id, token_hash, name) VALUES ($1, $2, $3, $4)",
      [tenantId, workspace.rows[0].id, tokenHash, installationName],
    );
    await client.query("COMMIT");
    console.log(
      "Installation created. Copy this token now; it will not be shown again:",
    );
    console.log(token);
    console.log("Tenant ID: " + tenantId);
    console.log("Workspace ID: " + workspace.rows[0].id);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void main().catch((error: unknown) => {
  console.error(
    "Installation provisioning failed",
    error instanceof Error ? error.message : "unknown error",
  );
  process.exitCode = 1;
});
