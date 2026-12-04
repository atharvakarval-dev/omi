import {
  Inject,
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from "@nestjs/common";
import { Queue } from "bullmq";
import type { Pool } from "pg";
import { POSTGRES_POOL } from "../database/database.module";
import { EVENT_QUEUE } from "../queue/queue.module";

interface OutboxRow {
  id: string;
  tenant_id: string;
  installation_id: string;
  capture_event_id: string;
  event_id: string;
  topic: string;
  attempts: number;
}

@Injectable()
export class OutboxDispatcher implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(OutboxDispatcher.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    @Inject(POSTGRES_POOL) private readonly pool: Pool,
    @Inject(EVENT_QUEUE) private readonly queue: Queue,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.dispatchSafely(), 1000);
    this.timer.unref();
    void this.dispatchSafely();
  }
  onApplicationShutdown(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async dispatchSafely(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      for (const row of await this.claimBatch()) await this.publish(row);
    } catch (error) {
      this.logger.warn(
        "Outbox dispatch attempt failed; pending rows will be retried",
      );
      this.logger.debug(
        error instanceof Error ? error.message : "unknown error",
      );
    } finally {
      this.running = false;
    }
  }

  private async claimBatch(): Promise<OutboxRow[]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<OutboxRow>(`UPDATE outbox_messages
        SET locked_at = now(), attempts = attempts + 1
        WHERE id IN (
          SELECT id FROM outbox_messages
          WHERE published_at IS NULL AND available_at <= now()
            AND (locked_at IS NULL OR locked_at < now() - interval '60 seconds')
          ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 20
        )
        RETURNING id, tenant_id, installation_id, capture_event_id, event_id, topic, attempts`);
      await client.query("COMMIT");
      return result.rows;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  private async publish(row: OutboxRow): Promise<void> {
    try {
      await this.queue.add(
        row.topic,
        {
          tenantId: row.tenant_id,
          installationId: row.installation_id,
          captureEventId: row.capture_event_id,
          eventId: row.event_id,
        },
        { jobId: row.id },
      );
      await this.pool.query(
        "UPDATE outbox_messages SET published_at = now(), locked_at = NULL, last_error = NULL WHERE id = $1",
        [row.id],
      );
    } catch (error) {
      const delayMs = Math.min(300_000, 1000 * 2 ** Math.min(row.attempts, 8));
      await this.pool.query(
        `UPDATE outbox_messages SET locked_at = NULL,
        available_at = now() + ($2::text || ' milliseconds')::interval, last_error = $3 WHERE id = $1`,
        [
          row.id,
          delayMs,
          (error instanceof Error
            ? error.message
            : "queue publish failed"
          ).slice(0, 2000),
        ],
      );
    }
  }
}
