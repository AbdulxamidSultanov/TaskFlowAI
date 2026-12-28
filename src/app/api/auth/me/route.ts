import { eq } from "drizzle-orm";

import { db } from "@/db";
import { workspaceMembers, workspaces } from "@/db/schema";
import { handleRoute, ok } from "@/lib/api/http";
import { readSettings } from "@/lib/services/bootstrap";
import { requireUser } from "@/lib/auth/session";

export async function GET() {
    return handleRoute(async () => {
        const user = await requireUser();

        const [settings, memberships] = await Promise.all([
            readSettings(user.id),
            db
                .select({
                    role: workspaceMembers.role,
                    joinedAt: workspaceMembers.joinedAt,
                    workspace: {
                        id: workspaces.id,
                        name: workspaces.name,
                        slug: workspaces.slug,
                        plan: workspaces.plan,
                    },
                })
                .from(workspaceMembers)
                .innerJoin(
                    workspaces,
                    eq(workspaces.id, workspaceMembers.workspaceId),
                )
                .where(eq(workspaceMembers.userId, user.id)),
        ]);

        return ok({ user, settings, memberships });
    });
}
