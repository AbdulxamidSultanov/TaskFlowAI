import { workspaceList } from "@/lib/services/bootstrap";
import { db } from "@/db";
import { workspaceMembers, workspaces } from "@/db/schema";
import { created, handleRoute, ok, parseBody } from "@/lib/api/http";
import { workspaceCreateSchema } from "@/lib/api/schemas";
import { requireUser } from "@/lib/auth/session";

export async function GET() {
    return handleRoute(async () => ok(await workspaceList(await requireUser())));
}

export async function POST(request: Request) {
    return handleRoute(async () => {
        const user = await requireUser();
        const input = await parseBody(request, workspaceCreateSchema);

        const workspace = await db.transaction(async (tx) => {
            const [workspace] = await tx
                .insert(workspaces)
                .values({
                    name: input.name,
                    slug: input.slug,
                    ownerId: user.id,
                    plan: input.plan ?? "free",
                })
                .returning();

            await tx.insert(workspaceMembers).values({
                workspaceId: workspace.id,
                userId: user.id,
                role: "owner",
            });

            return workspace;
        });

        return created(workspace);
    });
}
