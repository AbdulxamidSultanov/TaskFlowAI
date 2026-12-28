import { loadAccess } from "@/lib/auth/scope";
import type { AuthUser } from "@/lib/auth/session";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { userSettings, workspaceMembers, workspaces } from "@/db/schema";

export async function readSettings(userId: string) {
    const read = () =>
        db
            .select()
            .from(userSettings)
            .where(eq(userSettings.userId, userId))
            .limit(1);
    const [settings] = await read();
    if (settings) return settings;
    const [created] = await db
        .insert(userSettings)
        .values({ userId })
        .onConflictDoNothing()
        .returning();
    return created ?? (await read())[0];
}

export async function workspaceList(user: AuthUser) {
    const access = await loadAccess(user);
    const { ids } = access;

    if (ids.length === 0) {
        return [];
    }

    return db
        .select({
            id: workspaces.id,
            name: workspaces.name,
            slug: workspaces.slug,
            ownerId: workspaces.ownerId,
            plan: workspaces.plan,
            storageUsedBytes: workspaces.storageUsedBytes,
            storageLimitBytes: workspaces.storageLimitBytes,
            createdAt: workspaces.createdAt,
            updatedAt: workspaces.updatedAt,
            role: workspaceMembers.role,
            joinedAt: workspaceMembers.joinedAt,
            accessScope: workspaceMembers.accessScope,
            memberCount: sql<number>`(
                    select count(*) from workspace_members wm
                    where wm.workspace_id = ${workspaces.id} and wm.user_id in (select id from users where ${inArray(sql`id`, await access.visibleIds())})
                )`,
            projectCount: sql<number>`(
                    select count(*) from projects
                    where projects.workspace_id = ${workspaces.id} and ${access.projectFilter()}
                )`,
            taskCount: sql<number>`(
                    select count(*) from tasks
                    where tasks.workspace_id = ${workspaces.id} and ${access.taskFilter()}
                )`,
        })
        .from(workspaces)
        .leftJoin(
            workspaceMembers,
            sql`${workspaceMembers.workspaceId} = ${workspaces.id} and ${workspaceMembers.userId} = ${user.id}`,
        )
        .where(inArray(workspaces.id, ids))
        .orderBy(asc(workspaces.name));
}

export async function bootstrap(user: AuthUser) {
    const [settings, items] = await Promise.all([
        readSettings(user.id),
        workspaceList(user),
    ]);
    // Global admins may have access without an explicit membership.
    const memberships = items.flatMap(
        ({ role, joinedAt, id, name, slug, plan }) =>
            role && joinedAt
                ? [{ role, joinedAt, workspace: { id, name, slug, plan } }]
                : [],
    );
    return { user, settings, memberships, workspaces: items };
}
