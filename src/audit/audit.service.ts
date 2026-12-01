import type { Request } from "express";
import { logger } from "../config/logger";
import {
    AuditAction,
    type AuditActionName,
} from "../constant/audit-actions";
import {
    AuditLogRepository,
    type CreateAuditLogData,
} from "../repositories/audit-log.repository";

export interface AuditRecordInput {
    action: AuditActionName;
    actorUserId?: string | null;
    targetUserId?: string | null;
    /** Only non-sensitive fields belong here: never tokens, passwords, or OTPs. */
    metadata?: Record<string, unknown>;
    req?: Request;
}

/**
 * Writes security-relevant actions to the persistent AuditLog table. A failed
 * audit write is logged but never breaks the auth flow being recorded.
 */
export class AuditService {
    private readonly repository = new AuditLogRepository();

    async record(input: AuditRecordInput): Promise<void> {
        const userAgent = input.req?.headers["user-agent"];
        const data: CreateAuditLogData = {
            action: input.action,
            actorUserId: input.actorUserId ?? null,
            targetUserId: input.targetUserId ?? null,
            metadata: input.metadata
                ? JSON.stringify(input.metadata)
                : null,
            ipAddress: input.req?.ip ?? null,
            userAgent: typeof userAgent === "string" ? userAgent : null,
        };

        try {
            await this.repository.create(data);
        } catch (error) {
            logger.error("Failed to write audit log", {
                action: input.action,
                name: error instanceof Error ? error.name : "UnknownError",
                message: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            });
        }
    }
}

export { AuditAction };
