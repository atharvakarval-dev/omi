import { createHash } from "node:crypto";
import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import type { Pool } from "pg";
import { POSTGRES_POOL } from "../../database/database.module";

export interface InstallationPrincipal {
  readonly installationId: string;
  readonly tenantId: string;
  readonly workspaceId: string;
}
export type AuthenticatedRequest = Request & {
  installation: InstallationPrincipal;
};

@Injectable()
export class InstallationAuthGuard implements CanActivate {
  constructor(@Inject(POSTGRES_POOL) private readonly pool: Pool) {}
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const authorization = request.headers.authorization;
    if (!authorization?.startsWith("Bearer "))
      throw new UnauthorizedException("Installation token required");
    const token = authorization.slice("Bearer ".length).trim();
    if (token.length < 32 || token.length > 256)
      throw new UnauthorizedException("Invalid installation token");
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const result = await this.pool.query<{
      id: string;
      tenant_id: string;
      workspace_id: string;
    }>(
      "SELECT id, tenant_id, workspace_id FROM installations WHERE token_hash = $1 AND revoked_at IS NULL",
      [tokenHash],
    );
    const installation = result.rows[0];
    if (!installation)
      throw new UnauthorizedException("Invalid installation token");
    request.installation = {
      installationId: installation.id,
      tenantId: installation.tenant_id,
      workspaceId: installation.workspace_id,
    };
    return true;
  }
}
