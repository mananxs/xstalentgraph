import { NextResponse } from "next/server";
import { z } from "zod";
import { handleRoute } from "@/server/api/http";
import { requireRecruiter } from "@/server/auth";
import { listNotifications, markRead } from "@/server/notifications";

export const dynamic = "force-dynamic";

/** GET /api/notifications - the signed-in HR's latest notifications and the unread count. Polled by every open page of the platform. */
export async function GET(): Promise<Response> {
  return handleRoute(async () => {
    const recruiter = await requireRecruiter();
    return NextResponse.json(await listNotifications(recruiter.id));
  });
}

const body = z.object({ ids: z.array(z.string().uuid()).max(100).optional(), all: z.boolean().optional() });

/** POST /api/notifications - mark some (or all) notifications read. */
export async function POST(request: Request): Promise<Response> {
  return handleRoute(async () => {
    const recruiter = await requireRecruiter();
    const input = body.parse(await request.json().catch(() => ({})));
    const marked = await markRead(recruiter.id, input.all ? "all" : (input.ids ?? []));
    return NextResponse.json({ marked, ...(await listNotifications(recruiter.id)) });
  });
}
