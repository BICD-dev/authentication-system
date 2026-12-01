import type { AuditLog, Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";

export interface CreateAuditLogData {
    actorUserId?: string | null;
    targetUserId?: string | null;
    action: string;
    metadata?: string | null;
    ipAddress?: string | null;
    userAgent?: string | null;
}

export class AuditLogRepository {
    async create(
        data: CreateAuditLogData,
        tx?: Prisma.TransactionClient
    ): Promise<AuditLog> {
        const db = tx ?? prisma;
        return db.auditLog.create({ data });
    }
}
