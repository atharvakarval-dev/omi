import { Global, Module } from "@nestjs/common";
import { Pool } from "pg";
import { getConfig } from "../config";

export const POSTGRES_POOL = Symbol("POSTGRES_POOL");

@Global()
@Module({
  providers: [
    {
      provide: POSTGRES_POOL,
      useFactory: () => {
        const config = getConfig();
        return new Pool({
          connectionString: config.DATABASE_URL,
          max: 12,
          idleTimeoutMillis: 30_000,
          connectionTimeoutMillis: 3_000,
          statement_timeout: 10_000,
          application_name: "omi-api",
        });
      },
    },
    {
      provide: "DATABASE_POOL_SHUTDOWN",
      useFactory: (pool: Pool) => ({
        onApplicationShutdown: async () => pool.end(),
      }),
      inject: [POSTGRES_POOL],
    },
  ],
  exports: [POSTGRES_POOL],
})
export class DatabaseModule {}
