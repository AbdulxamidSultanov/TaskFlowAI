import { and, eq, inArray, isNull, or, sql, ne, type SQL } from "drizzle-orm";
import { db, type DbReader } from "@/db";
import {
    taskParticipants,
    departments,
    projects,
    tasks,
    users,
    workspaceMembers,
    workspaces,
} from "@/db/schema";
import { ApiError } from "@/lib/api/http";
import { getAccessibleWorkspaceIds, requireWorkspaceMember } from "./guards";
import type { AuthUser } from "./session";

// This snapshot belongs to a single read (or its transaction). Never share it
// between users or reuse it after changing membership or reporting lines.
export async function loadAccess(
    user: AuthUser,
    workspaceId?: string,
    store: DbReader = db,
) {
    const memberships = await store
        .select({
            id: workspaces.id,
            role: workspaceMembers.role,
            accessScope: workspaceMembers.accessScope,
        })
        .from(workspaces)
        .leftJoin(
            workspaceMembers,
            and(
                eq(workspaceMembers.workspaceId, workspaces.id),
                eq(workspaceMembers.userId, user.id),
            ),
        )
        .where(
            and(
                workspaceId !== undefined ? eq(workspaces.id, workspaceId) : undefined,
                user.role === "admin"
                    ? undefined
                    : eq(workspaceMembers.userId, user.id),
            ),
        );
    if (workspaceId !== undefined && !memberships.length)
        throw new ApiError(403, "Workspace access denied", "FORBIDDEN");

    const teams = memberships
        .filter(
            (m) =>
                m.accessScope === "team" &&
                m.role !== "owner" &&
                m.role !== "admin",
        )
        .map((m) => m.id);
    const reports = teams.length
        ? await store
              .select({
                  id: workspaceMembers.workspaceId,
                  manager: workspaceMembers.managerUserId,
                  member: workspaceMembers.userId,
              })
              .from(workspaceMembers)
              .where(inArray(workspaceMembers.workspaceId, teams))
        : [];
    const children = new Map<string, Map<string, string[]>>();
    for (const { id, manager, member } of reports) {
        if (!manager) continue;
        const tree = children.get(id) ?? new Map<string, string[]>();
        const list = tree.get(manager) ?? [];
        list.push(member);
        tree.set(manager, list);
        children.set(id, tree);
    }
    const entries = memberships.map(({ id, role, accessScope }) => {
        // A global admin may have no membership. Explicit roles still take precedence.
        const effectiveRole = role ?? "admin";
        const full =
            effectiveRole === "admin" ||
            effectiveRole === "owner" ||
            accessScope === "workspace";
        const people = new Set([user.id]);
        const tree = children.get(id);
        if (tree)
            for (const manager of people) {
                for (const member of tree.get(manager) ?? [])
                    people.add(member);
            }
        return {
            id,
            role: effectiveRole,
            accessScope,
            scope: full ? null : [...people],
        };
    });
    const byId = new Map(entries.map((m) => [m.id, m]));
    function membership(id: string) {
        const entry = byId.get(id);
        if (!entry)
            throw new ApiError(403, "Workspace access denied", "FORBIDDEN");
        return entry;
    }

    function branch(
        { id, scope }: (typeof entries)[number],
        includeParticipants: boolean,
    ) {
        return and(
            eq(tasks.workspaceId, id),
            scope === null
                ? undefined
                : or(
                      inArray(tasks.assigneeId, scope),
                      includeParticipants
                          ? inArray(
                                tasks.id,
                                store
                                    .select({ id: taskParticipants.taskId })
                                    .from(taskParticipants)
                                    .where(
                                        eq(taskParticipants.userId, user.id),
                                    ),
                            )
                          : undefined,
                  ),
        )!;
    }
    function taskFilter(includeArchived = false, includeParticipants = true) {
        return and(
            or(...entries.map((entry) => branch(entry, includeParticipants))) ??
                sql`0`,
            includeArchived ? undefined : isNull(tasks.archivedAt),
        )!;
    }
    function projectFilter() {
        return (
            or(
                ...entries.map((entry) =>
                    and(
                        eq(projects.workspaceId, entry.id),
                        entry.scope === null
                            ? undefined
                            : or(
                                  inArray(projects.ownerId, entry.scope),
                                  inArray(
                                      projects.id,
                                      store
                                          .select({ id: tasks.projectId })
                                          .from(tasks)
                                          .where(
                                              and(
                                                  branch(entry, false),
                                                  isNull(tasks.archivedAt),
                                              ),
                                          ),
                                  ),
                              ),
                    ),
                ),
            ) ?? sql`0`
        );
    }
    const fullIds = entries.filter((m) => m.scope === null).map((m) => m.id);
    async function visibleIds() {
        const ids = new Set([user.id]);
        for (const { scope } of entries)
            for (const id of scope ?? []) ids.add(id);
        if (fullIds.length) {
            const rows = await store
                .select({ id: workspaceMembers.userId })
                .from(workspaceMembers)
                .where(inArray(workspaceMembers.workspaceId, fullIds));
            for (const row of rows) ids.add(row.id);
        }
        return [...ids];
    }
    async function departmentFilter() {
        const people = await visibleIds();
        return (
            or(
                inArray(departments.workspaceId, fullIds),
                inArray(
                    departments.id,
                    store
                        .select({ id: users.departmentId })
                        .from(users)
                        .where(inArray(users.id, people)),
                ),
            ) ?? sql`0`
        );
    }
    return {
        ids: entries.map((m) => m.id),
        membership,
        taskFilter,
        projectFilter,
        visibleIds,
        departmentFilter,
    };
}

export type WorkspaceAccess = ReturnType<
    Awaited<ReturnType<typeof loadAccess>>["membership"]
>;

export async function workspaceScope(
    user: AuthUser,
    workspaceId: string,
    store: DbReader = db,
) {
    return (await loadAccess(user, workspaceId, store)).membership(workspaceId)
        .scope;
}

export async function visibleUserIds(user: AuthUser, workspaceId?: string) {
    return (await loadAccess(user, workspaceId)).visibleIds();
}

export async function taskScope(
    user: AuthUser,
    workspaceId?: string,
    includeArchived = false,
    includeParticipants = true,
    store: DbReader = db,
) {
    return (await loadAccess(user, workspaceId, store)).taskFilter(
        includeArchived,
        includeParticipants,
    );
}

export async function projectScope(
    user: AuthUser,
    workspaceId?: string,
    store: DbReader = db,
) {
    return (await loadAccess(user, workspaceId, store)).projectFilter();
}

export async function departmentScope(user: AuthUser) {
    return (await loadAccess(user)).departmentFilter();
}

export async function requireTaskAccess(
    user: AuthUser,
    taskId: string,
    write = false,
    store: DbReader = db,
) {
    const [task] = await store
        .select()
        .from(tasks)
        .where(
            and(
                eq(tasks.id, taskId),
                await taskScope(user, undefined, true, true, store),
            ),
        )
        .limit(1);
    if (!task)
        throw new ApiError(
            404,
            "Task not found or outside your scope",
            "NOT_FOUND",
        );
    await requireWorkspaceMember(
        user,
        task.workspaceId,
        write
            ? ["owner", "admin", "member"]
            : ["owner", "admin", "member", "viewer"],
        store,
    );
    return task;
}

export async function requireProjectAccess(
    user: AuthUser,
    projectId: string,
    write = false,
    store: DbReader = db,
) {
    const [project] = await store
        .select()
        .from(projects)
        .where(
            and(
                eq(projects.id, projectId),
                await projectScope(user, undefined, store),
            ),
        )
        .limit(1);
    if (!project)
        throw new ApiError(
            404,
            "Project not found or outside your scope",
            "NOT_FOUND",
        );
    await requireWorkspaceMember(
        user,
        project.workspaceId,
        write
            ? ["owner", "admin", "member"]
            : ["owner", "admin", "member", "viewer"],
        store,
    );
    return project;
}

export async function assertAssignable(
    user: AuthUser,
    workspaceId: string,
    assigneeId: string,
    store: DbReader = db,
) {
    const scope = await workspaceScope(user, workspaceId, store);
    const [row] = await store
        .select({ id: users.id })
        .from(workspaceMembers)
        .innerJoin(users, eq(users.id, workspaceMembers.userId))
        .where(
            and(
                eq(workspaceMembers.workspaceId, workspaceId),
                eq(users.id, assigneeId),
                eq(users.isActive, true),
                ne(workspaceMembers.role, "viewer"),
            ),
        )
        .limit(1);
    if (!row || (scope !== null && !scope.includes(assigneeId)))
        throw new ApiError(
            403,
            "Assignee is outside your scope",
            "ASSIGNEE_FORBIDDEN",
        );
}

export async function calendarScope(
    user: AuthUser,
    workspaceId?: string,
): Promise<SQL> {
    const { calendarEvents } = await import("@/db/schema");
    const ids = workspaceId
        ? [workspaceId]
        : await getAccessibleWorkspaceIds(user);
    const branches: SQL[] = [];
    for (const id of ids) {
        const scope = await workspaceScope(user, id);
        branches.push(
            and(
                eq(calendarEvents.workspaceId, id),
                scope === null
                    ? undefined
                    : or(
                          inArray(calendarEvents.createdById, scope),
                          inArray(
                              calendarEvents.taskId,
                              db
                                  .select({ id: tasks.id })
                                  .from(tasks)
                                  .where(await taskScope(user, id)),
                          ),
                      ),
            )!,
        );
    }
    return or(...branches) ?? sql`0`;
}

export async function assertCalendarRelations(
    user: AuthUser,
    workspaceId: string,
    input: {
        projectId?: string | null;
        taskId?: string | null;
        departmentId?: string | null;
    },
) {
    if (input.projectId) {
        const project = await requireProjectAccess(user, input.projectId);
        if (input.departmentId && input.departmentId !== project.departmentId)
            throw new ApiError(
                400,
                "Department must match project",
                "INVALID_RELATION",
            );
        if (project.workspaceId !== workspaceId)
            throw new ApiError(
                400,
                "Project outside workspace",
                "INVALID_RELATION",
            );
    }
    if (input.taskId) {
        const task = await requireTaskAccess(user, input.taskId);
        if (
            task.workspaceId !== workspaceId ||
            (input.projectId && task.projectId !== input.projectId)
        )
            throw new ApiError(
                400,
                "Task does not match workspace/project",
                "INVALID_RELATION",
            );
    }
    if (input.departmentId) {
        const [department] = await db
            .select()
            .from(departments)
            .where(
                and(
                    eq(departments.id, input.departmentId),
                    eq(departments.workspaceId, workspaceId),
                    await departmentScope(user),
                ),
            );
        if (!department)
            throw new ApiError(
                400,
                "Department outside scope",
                "INVALID_RELATION",
            );
    }
}
