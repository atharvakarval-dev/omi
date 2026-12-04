import { Inject, Injectable } from "@nestjs/common";
import type { Pool } from "pg";
import { POSTGRES_POOL } from "../../database/database.module";
import { REDIS_HEALTH } from "../../queue/queue.module";
import { getConfig } from "../../config";

@Injectable()
export class HealthService {
  constructor(
    @Inject(POSTGRES_POOL) private readonly pool: Pool,
    @Inject(REDIS_HEALTH)
    private readonly redisHealth: { ping(): Promise<unknown> },
  ) {}

  async readiness() {
    const dependencies: Record<string, "ok" | "degraded" | "unavailable"> = {
      database: "unavailable",
      queue: "unavailable",
    };
    const checks = await Promise.allSettled([
      this.pool.query("SELECT 1"),
      this.redisHealth.ping(),
    ]);
    dependencies.database =
      checks[0].status === "fulfilled" ? "ok" : "unavailable";
    dependencies.queue =
      checks[1].status === "fulfilled" ? "ok" : "unavailable";
    const status = Object.values(dependencies).every((value) => value === "ok")
      ? "ok"
      : "degraded";
    return {
      status,
      version: process.env.npm_package_version ?? "0.1.0",
      dependencies,
      checkedAt: new Date().toISOString(),
    };
  }
}
