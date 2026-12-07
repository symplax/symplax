import { prisma } from './prisma';

interface AuditParams {
  userId: string;
  action: string;
  status: 'success' | 'error' | 'warning';
  message?: string;
  ipAddress?: string;
  serverId?: string;
}

export function audit(params: AuditParams): void {
  (prisma as any).auditLog.create({
    data: {
      userId: params.userId,
      action: params.action,
      status: params.status,
      message: params.message ?? null,
      ipAddress: params.ipAddress ?? null,
      serverId: params.serverId ?? null,
    },
  }).catch((err: any) => console.error('[Audit]', err));
}
