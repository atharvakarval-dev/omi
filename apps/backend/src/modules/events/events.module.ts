import { Module } from "@nestjs/common";
import { InstallationAuthGuard } from "../auth/installation-auth.guard";
import { EventsController } from "./events.controller";
import { EventsService } from "./events.service";
@Module({
  controllers: [EventsController],
  providers: [EventsService, InstallationAuthGuard],
})
export class EventsModule {}
