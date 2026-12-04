import { describe, expect, it, vi } from "vitest";
import { HealthService } from "./health.service";

describe("API readiness", () => {
  it("reports ready only when both PostgreSQL and Redis respond", async () => {
    const service = new HealthService(
      {
        query: vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] }),
      } as never,
      { ping: vi.fn().mockResolvedValue("PONG") },
    );
    const result = await service.readiness();
    expect(result.status).toBe("ok");
    expect(result.dependencies).toEqual({ database: "ok", queue: "ok" });
  });

  it("degrades readiness when a required dependency is unavailable", async () => {
    const service = new HealthService(
      { query: vi.fn().mockRejectedValue(new Error("offline")) } as never,
      { ping: vi.fn().mockResolvedValue("PONG") },
    );
    const result = await service.readiness();
    expect(result.status).toBe("degraded");
    expect(result.dependencies).toEqual({
      database: "unavailable",
      queue: "ok",
    });
  });
});
