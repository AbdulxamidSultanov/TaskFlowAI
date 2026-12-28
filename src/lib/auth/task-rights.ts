import { and, eq } from "drizzle-orm";
import { db, type DbReader } from "@/db";
import { taskParticipants, type Task } from "@/db/schema";
import { ApiError } from "@/lib/api/http";
import { requireTaskAccess, loadAccess, type WorkspaceAccess } from "./scope";
import type { AuthUser } from "./session";
export type TaskPermissions = {
    view: boolean;
    edit: boolean;
    status: boolean;
    assign: boolean;
    changeDeadline: boolean;
    manageParticipants: boolean;
    manageDependencies: boolean;
    review: boolean;
    delete: boolean;
    comment: boolean;
    upload: boolean;
    trackTime: boolean;
    block: boolean;
    unblock: boolean;
};
export async function taskPermissions(
    user: AuthUser,
    task: Task,
    store: DbReader = db,
): Promise<TaskPermissions> {
    const access = await loadAccess(user, task.workspaceId, store);
    const [participant] = await store
        .select({ role: taskParticipants.role })
        .from(taskParticipants)
        .where(
            and(
                eq(taskParticipants.taskId, task.id),
                eq(taskParticipants.userId, user.id),
            ),
        );
    return evaluateTaskPermissions(
        user,
        task,
        access.membership(task.workspaceId),
        participant?.role,
    );
}

// Only call for a task returned by the server's visibility filter.
export function evaluateTaskPermissions(
    user: AuthUser,
    task: Task,
    membership: WorkspaceAccess,
    participantRole:
        typeof taskParticipants.$inferSelect.role | null | undefined,
): TaskPermissions {
    const { scope } = membership;
    const admin = membership.role === "owner" || membership.role === "admin";
    const supervisor =
        membership.accessScope === "team" &&
        ((task.assigneeId === user.id && task.creatorId === user.id) ||
            (task.assigneeId !== user.id &&
                task.assigneeId !== null &&
                scope !== null &&
                scope.includes(task.assigneeId)));
    const manager = membership.role !== "viewer" && (admin || supervisor);
    const worker = membership.role !== "viewer" && task.assigneeId === user.id;
    const contribute =
        membership.role !== "viewer" &&
        (manager || worker || participantRole === "contributor");
    return {
        view: true,
        edit: manager || worker,
        status: manager || worker,
        assign: manager,
        changeDeadline: manager,
        manageParticipants: manager,
        manageDependencies: manager,
        review:
            membership.role !== "viewer" &&
            task.assigneeId !== user.id &&
            (manager || (task.reviewerId === user.id && contribute)),
        delete: manager,
        comment: contribute,
        upload: contribute,
        trackTime: contribute,
        block: contribute,
        unblock:
            contribute &&
            (manager ||
                task.blockedById === user.id ||
                task.helperId === user.id),
    };
}
export async function requireTaskPermission(
    user: AuthUser,
    id: string,
    action: keyof TaskPermissions,
    store: DbReader = db,
) {
    const task = await requireTaskAccess(user, id, false, store);
    const permissions = await taskPermissions(user, task, store);
    if (!permissions[action])
        throw new ApiError(
            403,
            "This action is not allowed for this task",
            "FORBIDDEN",
        );
    return { task, permissions };
}
