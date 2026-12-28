import { asc, desc } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { tasks } from "@/db/schema";
import { handleRoute, ok, parseQuery } from "@/lib/api/http";
import { taskScope } from "@/lib/auth/scope";
import { requireUser } from "@/lib/auth/session";

const optionsQuery = z.object({ workspaceId: z.string().min(1) });

export async function GET(request: Request) {
    return handleRoute(async () => {
        const user = await requireUser();
        const { workspaceId } = await parseQuery(
            new URL(request.url),
            optionsQuery,
        );
        return ok(
            await db
                .select({
                    id: tasks.id,
                    title: tasks.title,
                    status: tasks.status,
                })
                .from(tasks)
                .where(await taskScope(user, workspaceId))
                .orderBy(asc(tasks.dueDate), desc(tasks.createdAt))
                .limit(100),
        );
    });
}
