import mongoose from "mongoose";
import { Project } from "../models/project.models.js";
import { Team } from "../models/team-models.js";
import { Workspace } from "../models/workspace.models.js";
import { WorkspaceActivity } from "../models/workspace-activity.models.js";
import { WorkspaceMessage } from "../models/workspace-message.models.js";
import { WorkspaceMilestone } from "../models/workspace-milestone.models.js";
import { WorkspaceResource } from "../models/workspace-resource.models.js";
import { WorkspaceTask } from "../models/workspace-task.models.js";
import { SolutionApproach } from "../models/solution-approach.models.js";
import { getTeamMentorUserId } from "./notification.service.js";
import { ApiError } from "./api-error.js";

export function isValidObjectId(id) {
  return mongoose.Types.ObjectId.isValid(id);
}

export function isSafeExternalUrl(raw) {
  if (!raw || typeof raw !== "string") return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeUrl(raw) {
  if (!raw) return undefined;
  try {
    const parsed = new URL(raw.trim());
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "").toLowerCase();
  } catch {
    return undefined;
  }
}

export async function logWorkspaceActivity({
  workspaceId,
  projectId,
  actorId,
  actionType,
  summary,
  relatedModel,
  relatedId,
  metadata = {},
}) {
  if (!workspaceId || !projectId || !actorId || !actionType || !summary) return null;
  try {
    const activity = await WorkspaceActivity.create({
      workspace: workspaceId,
      project: projectId,
      actor: actorId,
      actionType,
      summary: String(summary).trim().slice(0, 400),
      ...(relatedModel ? { relatedModel } : {}),
      ...(relatedId ? { relatedId } : {}),
      metadata,
    });
    await Workspace.findByIdAndUpdate(workspaceId, {
      $set: { lastActivityAt: new Date() },
    }).catch(() => {});
    return activity;
  } catch {
    return null;
  }
}

export async function postSystemMessage(workspaceId, actorId, content) {
  if (!workspaceId || !actorId || !content) return null;
  try {
    const msg = await WorkspaceMessage.create({
      workspace: workspaceId,
      sender: actorId,
      content: String(content).trim().slice(0, 1000),
      messageType: "system",
    });
    await Workspace.findByIdAndUpdate(workspaceId, {
      $set: { lastMessageAt: new Date(), lastActivityAt: new Date() },
    }).catch(() => {});
    return msg;
  } catch {
    return null;
  }
}

/**
 * Idempotently ensure a single workspace exists for a project.
 */
export async function ensureWorkspaceForProject(projectId, actorId) {
  if (!isValidObjectId(projectId)) {
    throw new ApiError(400, "Invalid project ID");
  }
  const project = await Project.findById(projectId).lean();
  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  let workspace = await Workspace.findOne({ project: project._id });
  let created = false;
  if (!workspace) {
    try {
      workspace = await Workspace.create({
        project: project._id,
        problem: project.problem || undefined,
        team: project.team || undefined,
        title: `${project.projectName} Workspace`.slice(0, 160),
        description: project.projectDescription
          ? String(project.projectDescription).slice(0, 1500)
          : "",
        visibility: "private",
        status: "active",
        createdBy: actorId || project.createdBy,
        lastActivityAt: new Date(),
      });
      created = true;
    } catch (err) {
      if (err?.code === 11000) {
        workspace = await Workspace.findOne({ project: project._id });
      } else {
        throw err;
      }
    }
  }

  if (created) {
    await logWorkspaceActivity({
      workspaceId: workspace._id,
      projectId: project._id,
      actorId: actorId || project.createdBy,
      actionType: "workspace_created",
      summary: `Workspace created for "${project.projectName}".`,
      relatedModel: "Workspace",
      relatedId: workspace._id,
    });
    await postSystemMessage(
      workspace._id,
      actorId || project.createdBy,
      `Collaborative workspace initialized for "${project.projectName}".`
    );
  }

  return { workspace, project, created };
}

/**
 * Server-side authorization check for workspace access.
 * Strictly verifies project ownership, team membership, accepted faculty mentor, or admin.
 */
export async function resolveWorkspaceAccess(user, workspaceOrId) {
  if (!user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const workspace =
    workspaceOrId && typeof workspaceOrId === "object" && workspaceOrId._id
      ? workspaceOrId
      : isValidObjectId(workspaceOrId)
        ? await Workspace.findById(workspaceOrId).lean()
        : null;

  if (!workspace) {
    throw new ApiError(404, "Workspace not found");
  }

  const project = await Project.findById(workspace.project).lean();
  if (!project) {
    throw new ApiError(404, "Associated project not found");
  }

  const userId = String(user._id);
  const isAdmin = user.role === "admin" || user.role === "super_admin";

  const team = project.team
    ? await Team.findById(project.team).select("name leader teamMembers").lean()
    : null;

  const isLeader = Boolean(
    (team?.leader && String(team.leader) === userId) ||
      String(project.createdBy) === userId
  );
  const isMember = Boolean(
    isLeader || (team?.teamMembers || []).some((m) => String(m) === userId)
  );

  let mentorUserId = null;
  if (project.team) {
    mentorUserId = await getTeamMentorUserId(project.team).catch(() => null);
  }
  const isMentor = Boolean(mentorUserId && String(mentorUserId) === userId);

  if (!isAdmin && !isMember && !isMentor) {
    throw new ApiError(403, "You do not have permission to access this workspace.");
  }

  const workspaceRole = isAdmin
    ? "admin"
    : isMentor
      ? "mentor"
      : isLeader
        ? "leader"
        : "member";

  return {
    workspace,
    project,
    team,
    mentorUserId,
    workspaceRole,
    isAdmin,
    isMentor,
    isLeader,
    isMember,
  };
}

/**
 * Recalculate milestone completion % from associated tasks (never misleading).
 */
export async function recalculateMilestoneProgress(milestoneId) {
  if (!milestoneId || !isValidObjectId(milestoneId)) return null;
  const tasks = await WorkspaceTask.find({ milestone: milestoneId })
    .select("status")
    .lean();
  if (tasks.length === 0) return null;

  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const inProgressCount = tasks.filter(
    (t) => t.status === "in_progress" || t.status === "under_review"
  ).length;
  const progressPercent = Math.round((completedCount / tasks.length) * 100);

  let completionStatus = "not_started";
  if (completedCount === tasks.length) {
    completionStatus = "completed";
  } else if (completedCount > 0 || inProgressCount > 0) {
    completionStatus = "in_progress";
  }

  const update = {
    progressPercent,
    completionStatus,
    ...(completionStatus === "completed" ? { completedAt: new Date() } : {}),
  };

  return WorkspaceMilestone.findByIdAndUpdate(
    milestoneId,
    { $set: update },
    { returnDocument: "after" }
  ).lean();
}

/**
 * Compute objective database-derived workspace collaboration analytics.
 * Does NOT use message counts or online time as productivity metrics.
 */
export async function computeWorkspaceAnalytics(workspaceId) {
  const now = new Date();
  const [tasks, milestones, resourcesCount, solutions, activities] = await Promise.all([
    WorkspaceTask.find({ workspace: workspaceId })
      .select("status priority dueDate createdAt completedAt comments")
      .lean(),
    WorkspaceMilestone.find({ workspace: workspaceId })
      .select("completionStatus progressPercent")
      .lean(),
    WorkspaceResource.countDocuments({ workspace: workspaceId }),
    SolutionApproach.find({ workspace: workspaceId })
      .select("reviewStatus failureRecord comments revisions createdAt reviewedAt")
      .lean(),
    WorkspaceActivity.find({ workspace: workspaceId })
      .select("actionType createdAt")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
  ]);

  const tasksByStatus = {
    backlog: 0,
    todo: 0,
    in_progress: 0,
    under_review: 0,
    completed: 0,
  };
  let overdueTasks = 0;
  let mentorTaskReviews = 0;
  const completionDurationsHours = [];

  for (const t of tasks) {
    if (t.status in tasksByStatus) tasksByStatus[t.status] += 1;
    if (t.status !== "completed" && t.dueDate && new Date(t.dueDate) < now) {
      overdueTasks += 1;
    }
    if (t.completedAt && t.createdAt) {
      const hrs = (new Date(t.completedAt) - new Date(t.createdAt)) / (1000 * 60 * 60);
      if (hrs >= 0) completionDurationsHours.push(hrs);
    }
    mentorTaskReviews += (t.comments || []).filter((c) => c.isMentorFeedback).length;
  }

  const avgTaskCompletionHours =
    completionDurationsHours.length > 0
      ? Number(
          (
            completionDurationsHours.reduce((a, b) => a + b, 0) /
            completionDurationsHours.length
          ).toFixed(1)
        )
      : null;

  const milestonesCompleted = milestones.filter(
    (m) => m.completionStatus === "completed"
  ).length;
  const overallMilestoneProgress =
    milestones.length > 0
      ? Math.round(
          milestones.reduce((sum, m) => sum + (m.progressPercent || 0), 0) /
            milestones.length
        )
      : 0;

  const solutionStats = {
    total: solutions.length,
    accepted: solutions.filter((s) => s.reviewStatus === "accepted" || s.reviewStatus === "implemented").length,
    requiresRevision: solutions.filter((s) => s.reviewStatus === "requires_revision").length,
    rejected: solutions.filter((s) => s.reviewStatus === "rejected").length,
    recordedFailures: solutions.filter((s) => Boolean(s.failureRecord)).length,
    mentorReviews: solutions.filter((s) => Boolean(s.reviewedAt)).length,
  };

  // Activity count by day (last 14 days)
  const dayBuckets = new Map();
  for (const act of activities) {
    const key = new Date(act.createdAt).toISOString().slice(0, 10);
    dayBuckets.set(key, (dayBuckets.get(key) || 0) + 1);
  }
  const activityTimeline = [...dayBuckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-14)
    .map(([date, count]) => ({ date, count }));

  return {
    tasks: {
      total: tasks.length,
      completed: tasksByStatus.completed,
      pending: tasks.length - tasksByStatus.completed,
      overdue: overdueTasks,
      byStatus: tasksByStatus,
      completionRate: tasks.length > 0 ? Math.round((tasksByStatus.completed / tasks.length) * 100) : 0,
      avgCompletionHours: avgTaskCompletionHours,
    },
    milestones: {
      total: milestones.length,
      completed: milestonesCompleted,
      averageProgress: overallMilestoneProgress,
    },
    resources: {
      total: resourcesCount,
    },
    solutions: solutionStats,
    mentorReviewsCompleted: mentorTaskReviews + solutionStats.mentorReviews,
    activityTimeline,
    note: "Metrics are derived strictly from recorded database entities. Message counts and online time are intentionally excluded.",
  };
}

export async function getWorkspaceRecipientIds(access, excludeUserId = null) {
  const ids = new Set();
  if (access.team?.leader) ids.add(String(access.team.leader));
  for (const m of access.team?.teamMembers || []) {
    if (m) ids.add(String(m));
  }
  if (access.mentorUserId) ids.add(String(access.mentorUserId));
  if (excludeUserId) ids.delete(String(excludeUserId));
  return [...ids];
}
