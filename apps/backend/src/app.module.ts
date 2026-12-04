import { Module } from "@nestjs/common";
import { DatabaseModule } from "./database/database.module";
import { EventsModule } from "./modules/events/events.module";
import { HealthModule } from "./modules/health/health.module";
import { QueueModule } from "./queue/queue.module";
import { OutboxModule } from "./outbox/outbox.module";

@Module({
  imports: [
    DatabaseModule,
    QueueModule,
    HealthModule,
    EventsModule,
    OutboxModule,
  ],
})
export class AppModule {}
