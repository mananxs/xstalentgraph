import { prisma } from "@/server/db";
import { createLogger } from "@/server/logger";

const log = createLogger("notifications");

export type NotificationKind = "sourcing_done" | "sourcing_stopped" | "sourcing_failed" | "analysis_done" | "batch_done" | "batch_failed" | "status_reminder" | "internal_db";
export type NotificationTone = "ok" | "info" | "warn" | "error";

export interface NotificationDto {
  id: string;
  kind: string;
  title: string;
  body: string | null;
  href: string | null;
  tone: string;
  createdAt: string;
  read: boolean;
}

const dto = (n: { id: string; kind: string; title: string; body: string | null; href: string | null; tone: string; createdAt: Date; readAt: Date | null }): NotificationDto => ({
  id: n.id, kind: n.kind, title: n.title, body: n.body, href: n.href, tone: n.tone, createdAt: n.createdAt.toISOString(), read: n.readAt !== null,
});

/**
 * Tells one HR something. Never throws: a notification must not break the work it reports on. The same automatic notice (same kind and title) within two
 * minutes is not repeated, so a retried command cannot spam the bell.
 */
export async function notify(p: { organizationId: string; recruiterId: string; kind: NotificationKind; title: string; body?: string | null; href?: string | null; tone?: NotificationTone }): Promise<NotificationDto | null> {
  try {
    // Only the automatic kinds (a retried command, a repeated report) are de-duplicated; what the HR does by hand is always answered.
    const byHand = p.kind === "status_reminder" || p.kind === "internal_db";
    const recent = byHand ? null : await prisma.notification.findFirst({
      where: { recruiterId: p.recruiterId, kind: p.kind, title: p.title, createdAt: { gt: new Date(Date.now() - 120_000) } },
      select: { id: true },
    });
    if (recent) return null;
    const row = await prisma.notification.create({
      data: { organizationId: p.organizationId, recruiterId: p.recruiterId, kind: p.kind, title: p.title.slice(0, 200), body: p.body?.slice(0, 500) ?? null, href: p.href ?? null, tone: p.tone ?? "info" },
    });
    return dto(row);
  } catch (error) {
    log.warn({ reason: (error as Error).message.slice(0, 160) }, "could not save a notification");
    return null;
  }
}

/** The HR's latest notifications (newest first) and how many are unread. */
export async function listNotifications(recruiterId: string, limit = 30): Promise<{ notifications: NotificationDto[]; unread: number }> {
  const [rows, unread] = await Promise.all([
    prisma.notification.findMany({ where: { recruiterId }, orderBy: { createdAt: "desc" }, take: Math.min(limit, 100) }),
    prisma.notification.count({ where: { recruiterId, readAt: null } }),
  ]);
  return { notifications: rows.map(dto), unread };
}

export async function markRead(recruiterId: string, ids: string[] | "all"): Promise<number> {
  const r = await prisma.notification.updateMany({ where: { recruiterId, readAt: null, ...(ids === "all" ? {} : { id: { in: ids } }) }, data: { readAt: new Date() } });
  return r.count;
}
