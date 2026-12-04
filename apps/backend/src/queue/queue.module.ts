import { Global, Module } from "@nestjs/common";
import { Queue, type ConnectionOptions } from "bullmq";
import Redis from "ioredis";
import { getConfig } from "../config";

export const EVENT_QUEUE = Symbol("EVENT_QUEUE");
export const REDIS_HEALTH = Symbol("REDIS_HEALTH");

function redisOptions(urlValue: string): ConnectionOptions {
  const url = new URL(urlValue);
  return {
    host: url.hostname,
    port: Number(url.port || (url.protocol === "rediss:" ? 6380 : 6379)),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : 0,
    tls: url.protocol === "rediss:" ? {} : undefined,
    maxRetriesPerRequest: null,
  };
}

@Global()
@Module({
  providers: [
    {
      provide: EVENT_QUEUE,
      useFactory: () =>
        new Queue("omi-events", {
          connection: redisOptions(getConfig().REDIS_URL),
          defaultJobOptions: {
            attempts: 5,
            backoff: { type: "exponential", delay: 1000 },
            removeOnComplete: { age: 86_400, count: 10_000 },
            removeOnFail: { age: 604_800, count: 50_000 },
          },
        }),
    },
    {
      provide: REDIS_HEALTH,
      useFactory: () =>
        new Redis(getConfig().REDIS_URL, {
          lazyConnect: true,
          maxRetriesPerRequest: 1,
          enableOfflineQueue: false,
          connectTimeout: 1500,
        }),
    },
    {
      provide: "QUEUE_CLIENT_SHUTDOWN",
      useFactory: (queue: Queue, redis: Redis) => ({
        onApplicationShutdown: async () => {
          await Promise.allSettled([queue.close(), redis.quit()]);
        },
      }),
      inject: [EVENT_QUEUE, REDIS_HEALTH],
    },
  ],
  exports: [EVENT_QUEUE, REDIS_HEALTH],
})
export class QueueModule {}
