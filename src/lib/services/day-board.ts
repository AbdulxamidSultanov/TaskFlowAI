import { openTaskRequests } from "./task-workflow";
import { and, asc, eq, gte, inArray, lt, ne, or, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
    taskParticipants,
    tasks,
    users,
    workspaceMembers,
    workspaces,
} from "@/db/schema";
import { loadAccess } from "@/lib/auth/scope";
import { ApiError } from "@/lib/api/http";
import { evaluateTaskPermissions } from "@/lib/auth/task-rights";
import type { AuthUser } from "@/lib/auth/session";
import { userDayBounds, dateAtHour } from "@/lib/time-zone";
export const boardQuery = z.object({
    workspaceId: z.string().min(1),
    assigneeId: z.string().optional(),
    status: z.string().optional(),
    fromDay: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    toDay: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
});
export async function getDayBoard(
    user: AuthUser,
    query: z.infer<typeof boardQuery>,
    supervisor = false,
    now = new Date(),
) {
    const access = await loadAccess(user, query.workspaceId);
    const membership = access.membership(query.workspaceId);
    if (
        supervisor &&
        (membership.role === "viewer" ||
            (membership.role === "member" && membership.accessScope !== "team"))
    )
        throw new ApiError(403, "Supervisor access required", "FORBIDDEN");
    const { day, start, end } = userDayBounds(now, user.timezone);
    const requests = await openTaskRequests(user.id, query.workspaceId);
    const conditions = [
        access.taskFilter(false, !supervisor),
        ne(tasks.status, "completed"),
        ne(tasks.status, "cancelled"),
    ];
    if (supervisor) {
        conditions.push(
            or(
                lt(tasks.dueDate, now),
                inArray(tasks.status, ["blocked", "under_review"]),
            )!,
        );
        const { scope } = membership;
        if (scope !== null)
            conditions.push(
                inArray(
                    tasks.assigneeId,
                    scope.filter((id) => id !== user.id),
                ),
            );
    } else {
        // Keep explicit actions, implicit reviews and unblocks even without a date.
        conditions.push(
            or(
                and(
                    or(
                        eq(tasks.assigneeId, user.id),
                        isNotNull(taskParticipants.taskId),
                    ),
                    or(
                        lt(tasks.dueDate, now),
                        and(gte(tasks.dueDate, start), lt(tasks.dueDate, end)),
                        and(
                            gte(tasks.startDate, start),
                            lt(tasks.startDate, end),
                        ),
                    ),
                ),
                inArray(tasks.status, ["under_review", "blocked"]),
                inArray(
                    tasks.id,
                    requests.map((r) => r.taskId),
                ),
            )!,
        );
    }
    if (query.assigneeId)
        conditions.push(eq(tasks.assigneeId, query.assigneeId));
    if (query.status)
        conditions.push(
            eq(tasks.status, query.status as typeof tasks.$inferSelect.status),
        );
    if (query.fromDay)
        conditions.push(
            gte(
                tasks.dueDate,
                userDayBounds(
                    dateAtHour(query.fromDay, user.timezone, 12),
                    user.timezone,
                ).start,
            ),
        );
    if (query.toDay)
        conditions.push(
            lt(
                tasks.dueDate,
                userDayBounds(
                    dateAtHour(query.toDay, user.timezone, 12),
                    user.timezone,
                ).end,
            ),
        );
    if (query.from) conditions.push(gte(tasks.dueDate, new Date(query.from)));
    if (query.to) conditions.push(lt(tasks.dueDate, new Date(query.to)));
    const rows = await db
        .select({
            task: tasks,
            assigneeName: users.name,
            participantRole: taskParticipants.role,
            managerId: workspaceMembers.managerUserId,
            ownerId: workspaces.ownerId,
        })
        .from(tasks)
        .innerJoin(workspaces, eq(workspaces.id, tasks.workspaceId))
        .leftJoin(
            workspaceMembers,
            and(
                eq(workspaceMembers.workspaceId, tasks.workspaceId),
                eq(workspaceMembers.userId, tasks.assigneeId),
            ),
        )
        .leftJoin(
            taskParticipants,
            and(
                eq(taskParticipants.taskId, tasks.id),
                eq(taskParticipants.userId, user.id),
            ),
        )
        .leftJoin(users, eq(users.id, tasks.assigneeId))
        .where(and(...conditions))
        .orderBy(asc(tasks.dueDate));
    const actionsByTask = new Map<string, typeof requests>();
    for (const request of requests) {
        const list = actionsByTask.get(request.taskId) ?? [];
        list.push(request);
        actionsByTask.set(request.taskId, list);
    }
    const cards = rows.map(
        ({ task, assigneeName, participantRole, managerId, ownerId }) => {
            const permissions = evaluateTaskPermissions(
                user,
                task,
                membership,
                participantRole,
            );
            const actions = (actionsByTask.get(task.id) ?? []).filter((r) =>
                r.kind === "review"
                    ? permissions.review
                    : r.kind === "unblock"
                      ? permissions.unblock
                      : permissions.comment,
            );
            if (
                task.status === "under_review" &&
                permissions.review &&
                !actions.some((r) => r.kind === "review")
            )
                actions.push({
                    id: `review:${task.id}`,
                    taskId: task.id,
                    targetUserId: user.id,
                    requestedById: null,
                    kind: "review",
                    reason: "",
                    createdAt: task.submittedAt ?? task.updatedAt,
                    requestedChange: null,
                    resolvedAt: null,
                });
            if (
                task.status === "blocked" &&
                permissions.unblock &&
                !actions.some((a) => a.kind === "unblock") &&
                (task.helperId ?? managerId ?? ownerId) === user.id
            )
                actions.push({
                    id: `unblock:${task.id}`,
                    taskId: task.id,
                    targetUserId: user.id,
                    requestedById: task.blockedById,
                    kind: "unblock",
                    reason: task.blockReason ?? "",
                    createdAt: task.blockedAt ?? task.updatedAt,
                    requestedChange: null,
                    resolvedAt: null,
                });
            return {
                ...task,
                assigneeName,
                permissions,
                actions,
                personal:
                    task.assigneeId === user.id ||
                    (!supervisor && participantRole !== null),
            };
        },
    );
    if (supervisor) {
        const groups = {
            overdue: cards.filter((t) => t.dueDate && t.dueDate < now),
            blocked: cards.filter((t) => t.status === "blocked"),
            review: cards.filter((t) => t.status === "under_review"),
        };
        return {
            day,
            timeZone: user.timezone,
            groups: {
                today: [] as typeof cards,
                action: [] as typeof cards,
                ...groups,
            },
            uniqueCount: new Set(
                Object.values(groups)
                    .flat()
                    .map((t) => t.id),
            ).size,
        };
    }
    const groups = {
        today: cards.filter(
            (t) =>
                t.personal &&
                ((t.dueDate && t.dueDate >= start && t.dueDate < end) ||
                    (t.startDate && t.startDate >= start && t.startDate < end)),
        ),
        overdue: cards.filter(
            (t) => t.personal && t.dueDate && t.dueDate < now,
        ),
        action: cards.filter((t) => t.actions.length > 0),
    };
    return {
        day,
        timeZone: user.timezone,
        groups: {
            blocked: [] as typeof cards,
            review: [] as typeof cards,
            ...groups,
        },
        uniqueCount: new Set(
            Object.values(groups)
                .flat()
                .map((t) => t.id),
        ).size,
    };
}
