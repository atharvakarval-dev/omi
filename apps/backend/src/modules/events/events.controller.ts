import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import {
  EngineeringEventSchema,
  RepositoryIndexReportSchema,
} from "@omi/contracts";
import type { EngineeringEvent, RepositoryIndexReport } from "@omi/contracts";
import { z } from "zod";
import {
  InstallationAuthGuard,
  type AuthenticatedRequest,
} from "../auth/installation-auth.guard";
import { EventsService } from "./events.service";

const CreateMeetingSchema = z.object({
  title: z.string().trim().min(1).max(240),
});
const CreateRepositorySchema = z.object({
  name: z.string().trim().min(1).max(160),
  remoteUrl: z.string().max(2048).optional(),
  defaultBranch: z.string().max(255).optional(),
});

@Controller()
@UseGuards(InstallationAuthGuard)
export class EventsController {
  constructor(private readonly events: EventsService) {}
  @Post("events")
  async ingest(@Req() request: AuthenticatedRequest, @Body() body: unknown) {
    const parsed = EngineeringEventSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException({
        code: "INVALID_EVENT",
        message: "Event does not match the supported engineering event schema.",
        issues: parsed.error.issues.map(({ code, path }) => ({ code, path })),
      });
    }
    return this.events.ingest(
      request.installation,
      parsed.data as EngineeringEvent,
    );
  }
  @Post("meetings")
  async createMeeting(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    const parsed = CreateMeetingSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({
        code: "INVALID_MEETING",
        issues: parsed.error.issues,
      });
    return this.events.createMeeting(request.installation, parsed.data.title);
  }
  @Post("meetings/:id/stop")
  stopMeeting(
    @Req() request: AuthenticatedRequest,
    @Param("id") meetingId: string,
  ) {
    return this.events.stopMeeting(request.installation, meetingId);
  }
  @Get("meetings")
  listMeetings(@Req() request: AuthenticatedRequest) {
    return this.events.listMeetings(request.installation);
  }
  @Post("repositories")
  async connectRepository(
    @Req() request: AuthenticatedRequest,
    @Body() body: unknown,
  ) {
    const parsed = CreateRepositorySchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({
        code: "INVALID_REPOSITORY",
        issues: parsed.error.issues,
      });
    return this.events.connectRepository(request.installation, parsed.data);
  }
  @Get("repositories")
  listRepositories(@Req() request: AuthenticatedRequest) {
    return this.events.listRepositories(request.installation);
  }
  @Post("repositories/:id/snapshots")
  async reportSnapshot(
    @Req() request: AuthenticatedRequest,
    @Param("id") repositoryId: string,
    @Body() body: unknown,
  ) {
    const parsed = RepositoryIndexReportSchema.safeParse(body);
    if (!parsed.success)
      throw new BadRequestException({
        code: "INVALID_REPOSITORY_SNAPSHOT",
        issues: parsed.error.issues,
      });
    return this.events.reportRepositorySnapshot(
      request.installation,
      repositoryId,
      parsed.data as RepositoryIndexReport,
    );
  }
  @Get("repositories/:id/snapshots/latest")
  latestSnapshot(
    @Req() request: AuthenticatedRequest,
    @Param("id") repositoryId: string,
  ) {
    return this.events.getLatestRepositorySnapshot(
      request.installation,
      repositoryId,
    );
  }
}
