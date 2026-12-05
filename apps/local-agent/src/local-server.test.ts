import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { startLocalAgentServer, type RunningLocalAgent } from "./local-server";

let root = "";
let running: RunningLocalAgent | undefined;
afterEach(async () => {
  if (running) {
    await running.close();
    running = undefined;
  }
  if (root) {
    await rm(root, { recursive: true, force: true });
    root = "";
  }
});

it("binds to loopback and requires the local bearer token", async () => {
  root = await mkdtemp(join(tmpdir(), "omi-local-api-"));
  const databasePath = join(root, "agent.sqlite");
  running = await startLocalAgentServer({
    port: 0,
    token: "test-token-".repeat(8),
    databasePath,
    origins: ["http://127.0.0.1:5173"],
  });
  const base = `http://127.0.0.1:${running.port}`;
  const denied = await fetch(base + "/api/v1/health");
  expect(denied.status).toBe(401);
  const accepted = await fetch(base + "/api/v1/health", {
    headers: { Authorization: "Bearer " + running.token },
  });
  expect(accepted.status).toBe(200);
  const rejectedOrigin = await fetch(base + "/api/v1/health", {
    headers: {
      Authorization: "Bearer " + running.token,
      Origin: "https://attacker.invalid",
    },
  });
  expect(rejectedOrigin.status).toBe(403);
});
