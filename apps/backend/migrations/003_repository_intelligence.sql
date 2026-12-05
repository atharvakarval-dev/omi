ALTER TABLE repository_snapshots
  DROP CONSTRAINT repository_snapshots_tenant_id_repository_id_commit_sha_key,
  ADD COLUMN working_tree_hash char(64),
  ADD COLUMN frameworks jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN indexed_symbol_count integer NOT NULL DEFAULT 0 CHECK (indexed_symbol_count >= 0),
  ADD COLUMN indexed_dependency_count integer NOT NULL DEFAULT 0 CHECK (indexed_dependency_count >= 0),
  ADD COLUMN indexed_endpoint_count integer NOT NULL DEFAULT 0 CHECK (indexed_endpoint_count >= 0),
  ADD COLUMN indexed_api_call_count integer NOT NULL DEFAULT 0 CHECK (indexed_api_call_count >= 0);

CREATE UNIQUE INDEX repository_snapshots_worktree_uq
  ON repository_snapshots(tenant_id, repository_id, working_tree_hash)
  WHERE working_tree_hash IS NOT NULL;
