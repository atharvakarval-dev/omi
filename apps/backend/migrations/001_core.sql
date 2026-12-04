CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, name),
  UNIQUE (tenant_id, id)
);

CREATE TABLE installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  token_hash char(64) NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id)
);

CREATE TABLE repositories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  name text NOT NULL,
  remote_url text,
  default_branch text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  UNIQUE (tenant_id, workspace_id, name),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id)
);

CREATE TABLE meetings (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'capturing' CHECK (status IN ('capturing', 'processing', 'ready', 'failed')),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, workspace_id, id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id)
);

CREATE TABLE repository_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  repository_id uuid NOT NULL,
  branch text NOT NULL,
  commit_sha text NOT NULL,
  indexed_file_count integer NOT NULL DEFAULT 0 CHECK (indexed_file_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, workspace_id, repository_id) REFERENCES repositories(tenant_id, workspace_id, id),
  UNIQUE (tenant_id, repository_id, commit_sha)
);

CREATE TABLE capture_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL,
  installation_id uuid NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL,
  session_id uuid NOT NULL,
  source text NOT NULL,
  event_type text NOT NULL,
  schema_version text NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 0),
  occurred_at timestamptz NOT NULL,
  repository_context jsonb,
  artifact_id uuid,
  payload jsonb NOT NULL,
  event_hash char(64) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (installation_id, event_id),
  FOREIGN KEY (tenant_id, workspace_id) REFERENCES workspaces(tenant_id, id),
  FOREIGN KEY (tenant_id, workspace_id, session_id) REFERENCES meetings(tenant_id, workspace_id, id)
);

CREATE INDEX capture_events_timeline_idx ON capture_events (tenant_id, session_id, occurred_at);
CREATE INDEX capture_events_workspace_idx ON capture_events (tenant_id, workspace_id, received_at DESC);

CREATE TABLE outbox_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  installation_id uuid NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  capture_event_id uuid NOT NULL REFERENCES capture_events(id) ON DELETE CASCADE,
  event_id uuid NOT NULL,
  topic text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  published_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (installation_id, event_id, topic)
);
CREATE INDEX outbox_pending_idx ON outbox_messages (available_at, created_at) WHERE published_at IS NULL;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['workspaces','repositories','meetings','repository_snapshots','capture_events']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = nullif(current_setting(''omi.tenant_id'', true), '''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''omi.tenant_id'', true), '''')::uuid)',
      table_name
    );
  END LOOP;
END $$;