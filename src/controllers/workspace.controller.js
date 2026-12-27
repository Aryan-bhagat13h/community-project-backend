import {
  MESSAGE_RATE_LIMIT,
  MILESTONE_STATUSES,
  RESOURCE_TYPES,
  SOLUTION_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
} from "../config/workspace.config.js";
import { SolutionApproach } from "../models/solution-approach.models.js";
import { SolutionAttempt } from "../models/solution-attempt.models.js";
import { Workspace } from "../models/workspace.models.js";
import { WorkspaceActivity } from "../models/workspace-activity.models.js";
import { WorkspaceMessage } from "../models/workspace-message.models.js";
import { WorkspaceMilestone } from "../models/workspace-milestone.models.js";
import { WorkspaceResource } from "../models/workspace-resource.models.js";
import { WorkspaceSummary } from "../models/workspace-summary.models.js";
import { WorkspaceTask } from "../models/workspace-task.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import { uploadOnCloudinary } from "../utils/cloudinary.js";
import { notifyUsers } from "../utils/notification.service.js";
import { checkMessageRateLimit, emitToWorkspace } from "../utils/socket.js";
import { generateWorkspaceAISummary } from "../utils/workspace-ai.service.js";
import {
  computeWorkspaceAnalytics,
  ensureWorkspaceForProject,
  getWorkspaceRecipientIds,
  isSafeExternalUrl,
  isValidObjectId,
  logWorkspaceActivity,
  normalizeUrl,
  postSystemMessage,
  recalculateMilestoneProgress,
  resolveWorkspaceAccess,
} from "../utils/workspace.service.js";

function cleanTags(raw) {
  const arr = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  return [...new Set(arr.map((t) => String(t || "").trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

// POST /api/v1/workspaces/project/:projectId  (get or idempotently create workspace)
export const getOrCreateProjectWorkspace = asyncHandler(async (req, res) => {
  const { projectId } = req.params;
  const { workspace, created } = await ensureWorkspaceForProject(projectId, req.user._id);
  const access = await resolveWorkspaceAccess(req.user, workspace);

  const cursor = (access.workspace.readCursors || []).find(
    (c) => String(c.user) === String(req.user._id)
  );
  const unreadCount = await WorkspaceMessage.countDocuments({
    workspace: workspace._id,
    isDeleted: false,
    sender: { $ne: req.user._id },
    ...(cursor?.lastReadAt ? { createdAt: { $gt: cursor.lastReadAt } } : {}),
  });

  const populated = await Workspace.findById(workspace._id)
    .populate("project", "projectName projectDescription status technologies academicYear lineageDepth")
    .populate("problem", "title category description")
    .populate({
      path: "team",
      select: "name leader teamMembers",
      populate: [
        { path: "leader", select: "fullname username email role" },
        { path: "teamMembers", select: "fullname username email role" },
      ],
    })
    .lean();

  return res.status(created ? 201 : 200).json(
    new ApiResponse(
      created ? 201 : 200,
      {
        workspace: populated,
        accessRole: access.workspaceRole,
        mentorUserId: access.mentorUserId,
        unreadCount,
      },
      created ? "Workspace created" : "Workspace fetched"
    )
  );
});

// ==================== MESSAGES ====================

// GET /api/v1/workspaces/:workspaceId/messages
export const listMessages = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { search, pinned, page = 1, limit = 30 } = req.query;

  const filter = { workspace: access.workspace._id, isDeleted: false };
  if (pinned === "true") filter.isPinned = true;
  if (search && String(search).trim()) {
    filter.content = { $regex: String(search).trim(), $options: "i" };
  }

  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.min(100, Math.max(1, Number(limit) || 30));

  const [items, total] = await Promise.all([
    WorkspaceMessage.find(filter)
      .populate("sender", "fullname username role")
      .populate({
        path: "replyTo",
        select: "content sender messageType",
        populate: { path: "sender", select: "fullname username" },
      })
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    WorkspaceMessage.countDocuments(filter),
  ]);

  // Mark read cursor for caller
  await Workspace.updateOne(
    { _id: access.workspace._id, "readCursors.user": req.user._id },
    { $set: { "readCursors.$.lastReadAt": new Date() } }
  ).then(async (r) => {
    if (r.matchedCount === 0) {
      await Workspace.updateOne(
        { _id: access.workspace._id },
        { $push: { readCursors: { user: req.user._id, lastReadAt: new Date() } } }
      );
    }
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      { items: items.reverse(), total, page: pageNum, limit: limitNum },
      "Messages fetched"
    )
  );
});

// POST /api/v1/workspaces/:workspaceId/messages
export const sendMessage = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  if (!checkMessageRateLimit(req.user._id)) {
    throw new ApiError(429, "Too many messages sent. Please wait a moment.");
  }

  const { content = "", replyTo, links, mentions } = req.body || {};
  const trimmed = String(content).trim();

  const uploadedAttachments = [];
  if (Array.isArray(req.files) && req.files.length > 0) {
    for (const file of req.files.slice(0, 3)) {
      const uploaded = await uploadOnCloudinary(file.path);
      if (uploaded?.secure_url) {
        uploadedAttachments.push({
          name: file.originalname,
          url: uploaded.secure_url,
          publicId: uploaded.public_id,
          mimeType: file.mimetype,
          size: file.size,
        });
      }
    }
  }

  const safeLinks = Array.isArray(links)
    ? links.filter((l) => isSafeExternalUrl(l)).slice(0, 5)
    : [];

  if (!trimmed && uploadedAttachments.length === 0 && safeLinks.length === 0) {
    throw new ApiError(400, "Message content, link, or attachment is required");
  }
  if (trimmed.length > MESSAGE_RATE_LIMIT.maxLength) {
    throw new ApiError(400, `Message exceeds maximum length of ${MESSAGE_RATE_LIMIT.maxLength} characters`);
  }

  const msg = await WorkspaceMessage.create({
    workspace: access.workspace._id,
    sender: req.user._id,
    content: trimmed,
    messageType:
      uploadedAttachments.length > 0
        ? "attachment"
        : safeLinks.length > 0 && !trimmed
          ? "link"
          : "text",
    ...(replyTo && isValidObjectId(replyTo) ? { replyTo } : {}),
    links: safeLinks,
    attachments: uploadedAttachments,
    mentions: Array.isArray(mentions)
      ? mentions.filter((id) => isValidObjectId(id)).slice(0, 10)
      : [],
  });

  await Workspace.findByIdAndUpdate(access.workspace._id, {
    $set: { lastMessageAt: new Date(), lastActivityAt: new Date() },
  });

  const populated = await WorkspaceMessage.findById(msg._id)
    .populate("sender", "fullname username role")
    .populate({
      path: "replyTo",
      select: "content sender",
      populate: { path: "sender", select: "fullname username" },
    })
    .lean();

  emitToWorkspace(access.workspace._id, "message:new", populated);

  // Notify ONLY direct mentions (never spam for ordinary chat messages)
  if (populated.mentions?.length > 0) {
    await notifyUsers({
      recipientIds: populated.mentions,
      senderId: req.user._id,
      type: "general",
      title: "You were mentioned in a project workspace",
      message: `${req.user.fullname || req.user.username}: "${trimmed.slice(0, 120)}"`,
      relatedModel: "Workspace",
      relatedId: access.workspace._id,
    }).catch(() => {});
  }

  return res.status(201).json(new ApiResponse(201, populated, "Message sent"));
});

// PATCH /api/v1/workspaces/:workspaceId/messages/:messageId
export const editMessage = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const msg = await WorkspaceMessage.findOne({
    _id: req.params.messageId,
    workspace: access.workspace._id,
    isDeleted: false,
  });
  if (!msg) throw new ApiError(404, "Message not found");
  if (String(msg.sender) !== String(req.user._id) && !access.isAdmin) {
    throw new ApiError(403, "You can only edit your own messages");
  }
  const content = String(req.body?.content || "").trim();
  if (!content) throw new ApiError(400, "Message content cannot be empty");

  msg.content = content.slice(0, MESSAGE_RATE_LIMIT.maxLength);
  msg.isEdited = true;
  msg.editedAt = new Date();
  await msg.save();

  const populated = await WorkspaceMessage.findById(msg._id)
    .populate("sender", "fullname username role")
    .lean();
  emitToWorkspace(access.workspace._id, "message:updated", populated);
  return res.status(200).json(new ApiResponse(200, populated, "Message updated"));
});

// DELETE /api/v1/workspaces/:workspaceId/messages/:messageId
export const deleteMessage = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const msg = await WorkspaceMessage.findOne({
    _id: req.params.messageId,
    workspace: access.workspace._id,
  });
  if (!msg) throw new ApiError(404, "Message not found");
  if (
    String(msg.sender) !== String(req.user._id) &&
    !access.isLeader &&
    !access.isAdmin
  ) {
    throw new ApiError(403, "Not authorized to delete this message");
  }
  msg.isDeleted = true;
  msg.content = "";
  await msg.save();

  emitToWorkspace(access.workspace._id, "message:deleted", {
    messageId: String(msg._id),
    workspaceId: String(access.workspace._id),
  });
  return res.status(200).json(new ApiResponse(200, { messageId: msg._id }, "Message deleted"));
});

// PATCH /api/v1/workspaces/:workspaceId/messages/:messageId/pin
export const togglePinMessage = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const msg = await WorkspaceMessage.findOne({
    _id: req.params.messageId,
    workspace: access.workspace._id,
    isDeleted: false,
  });
  if (!msg) throw new ApiError(404, "Message not found");
  msg.isPinned = !msg.isPinned;
  msg.pinnedBy = msg.isPinned ? req.user._id : undefined;
  await msg.save();

  if (msg.isPinned) {
    await logWorkspaceActivity({
      workspaceId: access.workspace._id,
      projectId: access.project._id,
      actorId: req.user._id,
      actionType: "message_pinned",
      summary: "Pinned an important message in discussion.",
      relatedModel: "WorkspaceMessage",
      relatedId: msg._id,
    });
  }

  emitToWorkspace(access.workspace._id, "message:updated", msg);
  return res.status(200).json(new ApiResponse(200, msg, msg.isPinned ? "Message pinned" : "Message unpinned"));
});

// ==================== TASKS (KANBAN) ====================

// GET /api/v1/workspaces/:workspaceId/tasks
export const listTasks = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { status, priority, assignee, milestone } = req.query;
  const filter = { workspace: access.workspace._id };
  if (status && TASK_STATUSES.includes(status)) filter.status = status;
  if (priority && TASK_PRIORITIES.includes(priority)) filter.priority = priority;
  if (assignee && isValidObjectId(assignee)) filter.assignee = assignee;
  if (milestone && isValidObjectId(milestone)) filter.milestone = milestone;

  const tasks = await WorkspaceTask.find(filter)
    .populate("assignee", "fullname username role")
    .populate("createdBy", "fullname username")
    .populate("milestone", "title completionStatus")
    .populate("comments.author", "fullname username role")
    .sort({ priority: -1, createdAt: -1 })
    .lean();

  return res.status(200).json(new ApiResponse(200, tasks, "Tasks fetched"));
});

// POST /api/v1/workspaces/:workspaceId/tasks
export const createTask = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { title, description, assignee, priority, status, dueDate, milestone } = req.body || {};
  if (!title || String(title).trim().length < 2) {
    throw new ApiError(400, "Task title is required");
  }
  const initialStatus = status && TASK_STATUSES.includes(status) ? status : "todo";
  const task = await WorkspaceTask.create({
    workspace: access.workspace._id,
    project: access.project._id,
    title: String(title).trim().slice(0, 200),
    description: description ? String(description).trim().slice(0, 2000) : "",
    assignee: assignee && isValidObjectId(assignee) ? assignee : undefined,
    priority: priority && TASK_PRIORITIES.includes(priority) ? priority : "medium",
    status: initialStatus,
    dueDate: dueDate ? new Date(dueDate) : undefined,
    milestone: milestone && isValidObjectId(milestone) ? milestone : undefined,
    statusHistory: [{ to: initialStatus, changedBy: req.user._id, note: "Task created" }],
    createdBy: req.user._id,
  });

  if (task.milestone) {
    await recalculateMilestoneProgress(task.milestone).catch(() => {});
  }

  await logWorkspaceActivity({
    workspaceId: access.workspace._id,
    projectId: access.project._id,
    actorId: req.user._id,
    actionType: task.assignee ? "task_assigned" : "task_created",
    summary: `Created task "${task.title}" (${task.priority}).`,
    relatedModel: "WorkspaceTask",
    relatedId: task._id,
  });

  if (task.assignee && String(task.assignee) !== String(req.user._id)) {
    await notifyUsers({
      recipientIds: [task.assignee],
      senderId: req.user._id,
      type: "general",
      title: "New Task Assigned",
      message: `You were assigned task "${task.title}" in ${access.project.projectName}.`,
      relatedModel: "WorkspaceTask",
      relatedId: task._id,
    }).catch(() => {});
  }

  const populated = await WorkspaceTask.findById(task._id)
    .populate("assignee", "fullname username role")
    .populate("milestone", "title")
    .lean();
  emitToWorkspace(access.workspace._id, "task:created", populated);

  return res.status(201).json(new ApiResponse(201, populated, "Task created"));
});

// PATCH /api/v1/workspaces/:workspaceId/tasks/:taskId
export const updateTask = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const task = await WorkspaceTask.findOne({
    _id: req.params.taskId,
    workspace: access.workspace._id,
  });
  if (!task) throw new ApiError(404, "Task not found");

  const { title, description, assignee, priority, status, dueDate, milestone, note, evidence } =
    req.body || {};

  const prevStatus = task.status;
  const prevMilestone = task.milestone;

  if (title !== undefined) task.title = String(title).trim().slice(0, 200);
  if (description !== undefined) task.description = String(description).trim().slice(0, 2000);
  if (assignee !== undefined) {
    task.assignee = assignee && isValidObjectId(assignee) ? assignee : undefined;
  }
  if (priority && TASK_PRIORITIES.includes(priority)) task.priority = priority;
  if (dueDate !== undefined) task.dueDate = dueDate ? new Date(dueDate) : undefined;
  if (milestone !== undefined) {
    task.milestone = milestone && isValidObjectId(milestone) ? milestone : undefined;
  }
  if (status && TASK_STATUSES.includes(status) && status !== prevStatus) {
    task.status = status;
    task.statusHistory.push({
      from: prevStatus,
      to: status,
      changedBy: req.user._id,
      note: note ? String(note).trim().slice(0, 300) : undefined,
    });
    if (status === "completed") task.completedAt = new Date();
  }
  if (evidence?.url && isSafeExternalUrl(evidence.url)) {
    task.evidence.push({
      label: evidence.label ? String(evidence.label).trim().slice(0, 160) : "Evidence link",
      url: evidence.url.trim(),
      submittedBy: req.user._id,
    });
  }

  await task.save();

  if (prevMilestone) await recalculateMilestoneProgress(prevMilestone).catch(() => {});
  if (task.milestone && String(task.milestone) !== String(prevMilestone)) {
    await recalculateMilestoneProgress(task.milestone).catch(() => {});
  }

  if (status && status !== prevStatus) {
    await logWorkspaceActivity({
      workspaceId: access.workspace._id,
      projectId: access.project._id,
      actorId: req.user._id,
      actionType: "task_status_changed",
      summary: `Moved task "${task.title}" from ${prevStatus} to ${status}.`,
      relatedModel: "WorkspaceTask",
      relatedId: task._id,
    });

    if (status === "under_review" && access.mentorUserId) {
      await notifyUsers({
        recipientIds: [access.mentorUserId],
        senderId: req.user._id,
        type: "general",
        title: "Task Ready for Review",
        message: `Task "${task.title}" was submitted for review.`,
        relatedModel: "WorkspaceTask",
        relatedId: task._id,
      }).catch(() => {});
    }
    if (status === "completed") {
      const recipients = await getWorkspaceRecipientIds(access, req.user._id);
      await notifyUsers({
        recipientIds: recipients,
        senderId: req.user._id,
        type: "general",
        title: "Task Completed",
        message: `Task "${task.title}" has been marked completed.`,
        relatedModel: "WorkspaceTask",
        relatedId: task._id,
      }).catch(() => {});
    }
  }

  const populated = await WorkspaceTask.findById(task._id)
    .populate("assignee", "fullname username role")
    .populate("milestone", "title completionStatus progressPercent")
    .populate("comments.author", "fullname username role")
    .lean();
  emitToWorkspace(access.workspace._id, "task:updated", populated);

  return res.status(200).json(new ApiResponse(200, populated, "Task updated"));
});

// POST /api/v1/workspaces/:workspaceId/tasks/:taskId/comments
export const addTaskComment = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const task = await WorkspaceTask.findOne({
    _id: req.params.taskId,
    workspace: access.workspace._id,
  });
  if (!task) throw new ApiError(404, "Task not found");

  const body = String(req.body?.body || "").trim();
  if (!body) throw new ApiError(400, "Comment body is required");

  const isMentorFeedback = access.isMentor || req.user.role === "faculty";
  task.comments.push({
    author: req.user._id,
    body: body.slice(0, 1000),
    isMentorFeedback,
  });
  await task.save();

  if (isMentorFeedback) {
    await logWorkspaceActivity({
      workspaceId: access.workspace._id,
      projectId: access.project._id,
      actorId: req.user._id,
      actionType: "mentor_feedback_submitted",
      summary: `Mentor feedback added on task "${task.title}".`,
      relatedModel: "WorkspaceTask",
      relatedId: task._id,
    });
    await notifyUsers({
      recipientIds: [task.assignee || task.createdBy],
      senderId: req.user._id,
      type: "general",
      title: "Mentor Feedback on Task",
      message: `${req.user.fullname || "Your mentor"} commented on "${task.title}".`,
      relatedModel: "WorkspaceTask",
      relatedId: task._id,
    }).catch(() => {});
  }

  const populated = await WorkspaceTask.findById(task._id)
    .populate("comments.author", "fullname username role")
    .lean();
  emitToWorkspace(access.workspace._id, "task:updated", populated);
  return res.status(201).json(new ApiResponse(201, populated, "Comment added"));
});

// ==================== RESEARCH RESOURCES ====================

// GET /api/v1/workspaces/:workspaceId/resources
export const listResources = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { resourceType, tag, search } = req.query;
  const filter = { workspace: access.workspace._id };
  if (resourceType && RESOURCE_TYPES.includes(resourceType)) filter.resourceType = resourceType;
  if (tag) filter.tags = String(tag).trim().toLowerCase();
  if (search && String(search).trim()) {
    const q = String(search).trim();
    filter.$or = [
      { title: { $regex: q, $options: "i" } },
      { description: { $regex: q, $options: "i" } },
      { doi: { $regex: q, $options: "i" } },
    ];
  }

  const resources = await WorkspaceResource.find(filter)
    .populate("contributor", "fullname username role")
    .populate("relatedTask", "title status")
    .sort({ createdAt: -1 })
    .lean();

  return res.status(200).json(new ApiResponse(200, resources, "Resources fetched"));
});

// POST /api/v1/workspaces/:workspaceId/resources
export const addResource = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { title, description, resourceType, url, doi, tags, relatedTask } = req.body || {};
  if (!title || String(title).trim().length < 2) {
    throw new ApiError(400, "Resource title is required");
  }

  let fileUrl = url && isSafeExternalUrl(url) ? url.trim() : undefined;
  let filePublicId;
  let fileMimeType;
  let fileSize;

  if (req.file?.path) {
    const uploaded = await uploadOnCloudinary(req.file.path);
    if (!uploaded?.secure_url) {
      throw new ApiError(500, "Failed to upload resource file");
    }
    fileUrl = uploaded.secure_url;
    filePublicId = uploaded.public_id;
    fileMimeType = req.file.mimetype;
    fileSize = req.file.size;
  }

  if (!fileUrl && !doi) {
    throw new ApiError(400, "Provide a valid http(s) URL, DOI, or upload a file");
  }

  const normalized = normalizeUrl(fileUrl);
  if (normalized) {
    const duplicate = await WorkspaceResource.findOne({
      workspace: access.workspace._id,
      normalizedUrl: normalized,
    }).lean();
    if (duplicate) {
      throw new ApiError(409, "This resource URL already exists in the workspace library");
    }
  }

  const resource = await WorkspaceResource.create({
    workspace: access.workspace._id,
    project: access.project._id,
    title: String(title).trim().slice(0, 220),
    description: description ? String(description).trim().slice(0, 1500) : "",
    resourceType: resourceType && RESOURCE_TYPES.includes(resourceType) ? resourceType : "website",
    url: fileUrl,
    normalizedUrl: normalized,
    doi: doi ? String(doi).trim().slice(0, 120) : undefined,
    filePublicId,
    fileMimeType,
    fileSize,
    tags: cleanTags(tags),
    relatedTask: relatedTask && isValidObjectId(relatedTask) ? relatedTask : undefined,
    contributor: req.user._id,
  });

  await logWorkspaceActivity({
    workspaceId: access.workspace._id,
    projectId: access.project._id,
    actorId: req.user._id,
    actionType: "resource_added",
    summary: `Added research resource "${resource.title}".`,
    relatedModel: "WorkspaceResource",
    relatedId: resource._id,
  });

  const populated = await WorkspaceResource.findById(resource._id)
    .populate("contributor", "fullname username role")
    .lean();
  emitToWorkspace(access.workspace._id, "resource:created", populated);

  return res.status(201).json(new ApiResponse(201, populated, "Resource added"));
});

// ==================== SOLUTION APPROACHES ====================

// GET /api/v1/workspaces/:workspaceId/solutions
export const listSolutions = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const solutions = await SolutionApproach.find({ workspace: access.workspace._id })
    .populate("proposedBy", "fullname username role")
    .populate("reviewedBy", "fullname username role")
    .populate("comments.author", "fullname username role")
    .sort({ createdAt: -1 })
    .lean();
  return res.status(200).json(new ApiResponse(200, solutions, "Solution approaches fetched"));
});

// POST /api/v1/workspaces/:workspaceId/solutions
export const createSolution = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const {
    title,
    proposedApproach,
    technicalMethodology,
    expectedOutcome,
    requiredResources,
    potentialLimitations,
    supportingEvidence,
  } = req.body || {};

  if (!title || !proposedApproach) {
    throw new ApiError(400, "title and proposedApproach are required");
  }

  const solution = await SolutionApproach.create({
    workspace: access.workspace._id,
    project: access.project._id,
    problem: access.project.problem || undefined,
    title: String(title).trim().slice(0, 200),
    proposedApproach: String(proposedApproach).trim().slice(0, 3000),
    technicalMethodology: technicalMethodology ? String(technicalMethodology).trim().slice(0, 2500) : "",
    expectedOutcome: expectedOutcome ? String(expectedOutcome).trim().slice(0, 1500) : "",
    requiredResources: Array.isArray(requiredResources) ? requiredResources.slice(0, 15) : [],
    potentialLimitations: Array.isArray(potentialLimitations) ? potentialLimitations.slice(0, 15) : [],
    supportingEvidence: Array.isArray(supportingEvidence) ? supportingEvidence.slice(0, 15) : [],
    reviewStatus: "proposed",
    version: 1,
    revisions: [
      {
        version: 1,
        reviewStatus: "proposed",
        proposedApproach: String(proposedApproach).trim().slice(0, 3000),
        technicalMethodology: technicalMethodology ? String(technicalMethodology).trim().slice(0, 2500) : "",
        changedBy: req.user._id,
        note: "Initial proposal",
      },
    ],
    proposedBy: req.user._id,
  });

  await logWorkspaceActivity({
    workspaceId: access.workspace._id,
    projectId: access.project._id,
    actorId: req.user._id,
    actionType: "solution_proposed",
    summary: `Proposed solution approach "${solution.title}".`,
    relatedModel: "SolutionApproach",
    relatedId: solution._id,
  });

  emitToWorkspace(access.workspace._id, "solution:created", solution);
  return res.status(201).json(new ApiResponse(201, solution, "Solution approach proposed"));
});

// PATCH /api/v1/workspaces/:workspaceId/solutions/:solutionId/review
export const reviewSolution = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { reviewStatus, reviewNotes } = req.body || {};
  if (!reviewStatus || !SOLUTION_STATUSES.includes(reviewStatus)) {
    throw new ApiError(400, "Invalid reviewStatus");
  }

  const solution = await SolutionApproach.findOne({
    _id: req.params.solutionId,
    workspace: access.workspace._id,
  });
  if (!solution) throw new ApiError(404, "Solution approach not found");

  solution.version += 1;
  solution.reviewStatus = reviewStatus;
  solution.reviewedBy = req.user._id;
  solution.reviewedAt = new Date();
  solution.reviewNotes = reviewNotes ? String(reviewNotes).trim().slice(0, 1000) : undefined;
  solution.revisions.push({
    version: solution.version,
    reviewStatus,
    proposedApproach: solution.proposedApproach,
    technicalMethodology: solution.technicalMethodology,
    changedBy: req.user._id,
    note: solution.reviewNotes || `Status updated to ${reviewStatus}`,
  });
  await solution.save();

  await logWorkspaceActivity({
    workspaceId: access.workspace._id,
    projectId: access.project._id,
    actorId: req.user._id,
    actionType: "solution_reviewed",
    summary: `Solution "${solution.title}" marked as ${reviewStatus}.`,
    relatedModel: "SolutionApproach",
    relatedId: solution._id,
  });

  await notifyUsers({
    recipientIds: [solution.proposedBy],
    senderId: req.user._id,
    type: "general",
    title: "Solution Approach Reviewed",
    message: `Your approach "${solution.title}" was updated to ${reviewStatus.replace("_", " ")}.`,
    relatedModel: "SolutionApproach",
    relatedId: solution._id,
  }).catch(() => {});

  emitToWorkspace(access.workspace._id, "solution:updated", solution);
  return res.status(200).json(new ApiResponse(200, solution, "Solution approach reviewed"));
});

// POST /api/v1/workspaces/:workspaceId/solutions/:solutionId/record-failure
export const recordSolutionFailure = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const solution = await SolutionApproach.findOne({
    _id: req.params.solutionId,
    workspace: access.workspace._id,
  });
  if (!solution) throw new ApiError(404, "Solution approach not found");

  const {
    reasonForFailure,
    experimentalEvidence,
    lessonsLearned,
    possibleImprovements,
    alternativeApproaches,
    humanConfirmed,
    syncToKnowledgeMemory,
  } = req.body || {};

  if (!reasonForFailure) {
    throw new ApiError(400, "reasonForFailure is required");
  }

  solution.failureRecord = {
    reasonForFailure: String(reasonForFailure).trim().slice(0, 1500),
    experimentalEvidence: experimentalEvidence ? String(experimentalEvidence).trim().slice(0, 1500) : "",
    lessonsLearned: lessonsLearned ? String(lessonsLearned).trim().slice(0, 1500) : "",
    possibleImprovements: possibleImprovements ? String(possibleImprovements).trim().slice(0, 1000) : "",
    alternativeApproaches: alternativeApproaches ? String(alternativeApproaches).trim().slice(0, 1000) : "",
    humanConfirmed: Boolean(humanConfirmed),
    recordedBy: req.user._id,
    recordedAt: new Date(),
  };

  // Only sync to Stage 5 Knowledge Memory when humanConfirmed is explicitly true
  if (syncToKnowledgeMemory && humanConfirmed && access.project.problem) {
    const attempt = await SolutionAttempt.create({
      problem: access.project.problem,
      project: access.project._id,
      team: access.project.team,
      attemptTitle: solution.title.slice(0, 160),
      approachDescription: solution.proposedApproach.slice(0, 3000),
      outcomeStatus: "failed",
      failureReasons: [
        {
          category: "technical_limitation",
          description: String(reasonForFailure).trim().slice(0, 1000),
          confidenceStatus: "user_reported",
        },
      ],
      lessonsLearned: lessonsLearned ? [String(lessonsLearned).trim().slice(0, 600)] : [],
      suggestedImprovements: possibleImprovements
        ? [String(possibleImprovements).trim().slice(0, 600)]
        : [],
      visibility: "institution",
      reviewStatus: "submitted",
      createdBy: req.user._id,
    }).catch(() => null);
    if (attempt) {
      solution.linkedSolutionAttempt = attempt._id;
    }
  }

  await solution.save();

  await logWorkspaceActivity({
    workspaceId: access.workspace._id,
    projectId: access.project._id,
    actorId: req.user._id,
    actionType: "solution_failure_recorded",
    summary: `Recorded failure analysis for "${solution.title}".`,
    relatedModel: "SolutionApproach",
    relatedId: solution._id,
  });

  emitToWorkspace(access.workspace._id, "solution:updated", solution);
  return res.status(200).json(new ApiResponse(200, solution, "Failure analysis recorded"));
});

// ==================== MILESTONES ====================

// GET /api/v1/workspaces/:workspaceId/milestones
export const listMilestones = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const milestones = await WorkspaceMilestone.find({ workspace: access.workspace._id })
    .populate("responsibleMembers", "fullname username role")
    .sort({ order: 1, createdAt: 1 })
    .lean();
  return res.status(200).json(new ApiResponse(200, milestones, "Milestones fetched"));
});

// POST /api/v1/workspaces/:workspaceId/milestones
export const createMilestone = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { title, description, targetDate, order, responsibleMembers } = req.body || {};
  if (!title || String(title).trim().length < 2) {
    throw new ApiError(400, "Milestone title is required");
  }

  const milestone = await WorkspaceMilestone.create({
    workspace: access.workspace._id,
    project: access.project._id,
    title: String(title).trim().slice(0, 180),
    description: description ? String(description).trim().slice(0, 1200) : "",
    targetDate: targetDate ? new Date(targetDate) : undefined,
    order: Number.isFinite(Number(order)) ? Number(order) : 0,
    responsibleMembers: Array.isArray(responsibleMembers)
      ? responsibleMembers.filter((id) => isValidObjectId(id)).slice(0, 10)
      : [],
    createdBy: req.user._id,
  });

  await logWorkspaceActivity({
    workspaceId: access.workspace._id,
    projectId: access.project._id,
    actorId: req.user._id,
    actionType: "milestone_created",
    summary: `Created milestone "${milestone.title}".`,
    relatedModel: "WorkspaceMilestone",
    relatedId: milestone._id,
  });

  emitToWorkspace(access.workspace._id, "milestone:created", milestone);
  return res.status(201).json(new ApiResponse(201, milestone, "Milestone created"));
});

// PATCH /api/v1/workspaces/:workspaceId/milestones/:milestoneId
export const updateMilestone = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const milestone = await WorkspaceMilestone.findOne({
    _id: req.params.milestoneId,
    workspace: access.workspace._id,
  });
  if (!milestone) throw new ApiError(404, "Milestone not found");

  const { title, description, targetDate, completionStatus } = req.body || {};
  if (title !== undefined) milestone.title = String(title).trim().slice(0, 180);
  if (description !== undefined) milestone.description = String(description).trim().slice(0, 1200);
  if (targetDate !== undefined) milestone.targetDate = targetDate ? new Date(targetDate) : undefined;
  if (completionStatus && MILESTONE_STATUSES.includes(completionStatus)) {
    milestone.completionStatus = completionStatus;
    if (completionStatus === "completed") {
      milestone.progressPercent = 100;
      milestone.completedAt = new Date();
    }
  }
  await milestone.save();

  if (completionStatus === "completed") {
    await logWorkspaceActivity({
      workspaceId: access.workspace._id,
      projectId: access.project._id,
      actorId: req.user._id,
      actionType: "milestone_completed",
      summary: `Completed milestone "${milestone.title}".`,
      relatedModel: "WorkspaceMilestone",
      relatedId: milestone._id,
    });
    await postSystemMessage(
      access.workspace._id,
      req.user._id,
      `Milestone completed: "${milestone.title}".`
    );
  }

  emitToWorkspace(access.workspace._id, "milestone:updated", milestone);
  return res.status(200).json(new ApiResponse(200, milestone, "Milestone updated"));
});

// ==================== ACTIVITY, ANALYTICS & AI SUMMARY ====================

// GET /api/v1/workspaces/:workspaceId/activity
export const listActivity = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const { page = 1, limit = 30 } = req.query;
  const pageNum = Math.max(1, Number(page) || 1);
  const limitNum = Math.min(100, Math.max(1, Number(limit) || 30));

  const [items, total] = await Promise.all([
    WorkspaceActivity.find({ workspace: access.workspace._id })
      .populate("actor", "fullname username role")
      .sort({ createdAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum)
      .lean(),
    WorkspaceActivity.countDocuments({ workspace: access.workspace._id }),
  ]);

  return res
    .status(200)
    .json(new ApiResponse(200, { items, total, page: pageNum, limit: limitNum }, "Activity fetched"));
});

// GET /api/v1/workspaces/:workspaceId/analytics
export const getAnalytics = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const analytics = await computeWorkspaceAnalytics(access.workspace._id);
  return res.status(200).json(new ApiResponse(200, analytics, "Workspace analytics computed"));
});

// GET /api/v1/workspaces/:workspaceId/summary
export const getLatestSummary = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const summary = await WorkspaceSummary.findOne({ workspace: access.workspace._id })
    .sort({ createdAt: -1 })
    .lean();
  return res.status(200).json(new ApiResponse(200, summary || null, "Latest summary fetched"));
});

// POST /api/v1/workspaces/:workspaceId/summary/generate
export const generateSummary = asyncHandler(async (req, res) => {
  const access = await resolveWorkspaceAccess(req.user, req.params.workspaceId);
  const result = await generateWorkspaceAISummary(access.workspace, { userId: req.user._id });
  if (!result.ok) {
    return res.status(200).json(
      new ApiResponse(200, result, result.message || "AI summary unavailable")
    );
  }
  await logWorkspaceActivity({
    workspaceId: access.workspace._id,
    projectId: access.project._id,
    actorId: req.user._id,
    actionType: "summary_generated",
    summary: result.cached
      ? "Retrieved cached AI workspace summary."
      : "Generated incremental AI workspace summary.",
    relatedModel: "Workspace",
    relatedId: access.workspace._id,
  });
  return res.status(200).json(new ApiResponse(200, result, "Workspace AI summary ready"));
});
