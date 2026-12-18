import mongoose from "mongoose";
import { Problem } from "../models/problem.models.js";
import { asyncHandler } from "../utils/async-handler.js";
import { ApiResponse } from "../utils/api-response.js";
import { ApiError } from "../utils/api-error.js";
import { recordAuditLog } from "../utils/audit-log.service.js";
import { notifyUsers } from "../utils/notification.service.js";
import {
  verifyProblemWithAI,
  autoVerifyPendingProblems,
} from "../utils/problem-verification.service.js";

const VERIFICATION_STATUSES = [
  "pending",
  "under_review",
  "verified",
  "rejected",
  "needs_revision",
];

const SORTABLE_FIELDS = ["createdAt", "updatedAt", "status", "verificationStatus"];

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const parsePositiveInt = (value, fallback, max = Infinity) => {
  const n = parseInt(value, 10);
  if (Number.isNaN(n) || n < 1) return fallback;
  return Math.min(n, max);
};

const queryString = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

const updateVerificationStatus = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const status = queryString(req.body.verificationStatus);
  if (!status || !VERIFICATION_STATUSES.includes(status)) {
    throw new ApiError(
      400,
      `verificationStatus must be one of: ${VERIFICATION_STATUSES.join(", ")}`
    );
  }

  const problem = await Problem.findById(problemId);
  if (!problem) {
    throw new ApiError(404, "Problem not found");
  }

  problem.verificationStatus = status;
  if (status === "rejected") {
    problem.isRejected = true;
    problem.rejectedAt = problem.rejectedAt || new Date();
    problem.rejectedBy = problem.rejectedBy || req.user._id;
  } else {
    problem.isRejected = false;
  }
  await problem.save();

  await recordAuditLog({
    req,
    action: status === "verified" ? "problem_verified" : "problem_status_updated",
    targetModel: "Problem",
    targetId: problem._id,
    summary: `Problem "${problem.title}" verification status set to ${status}`,
    details: { verificationStatus: status },
  });

  if (problem.reportedBy) {
    await notifyUsers({
      recipientIds: [problem.reportedBy],
      senderId: req.user._id,
      type: "general",
      title: `Problem Verification Updated: ${status.replace(/_/g, " ")}`,
      message: `Your reported problem "${problem.title}" verification status is now "${status.replace(/_/g, " ")}".`,
      relatedModel: "Problem",
      relatedId: problem._id,
      sendEmail: ["verified", "rejected", "needs_revision"].includes(status),
      emailSubject: `Problem Status Update: ${problem.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, problem, "Verification status updated successfully"));
});

const rejectProblem = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid issue id");
  }

  const { rejectionReason } = req.body ?? {};

  if (typeof rejectionReason !== "string" || rejectionReason.trim() === "") {
    throw new ApiError(400, "Rejection reason is required");
  }

  const problem = await Problem.findOneAndUpdate(
    { _id: problemId, isDeleted: false },
    {
      $set: {
        verificationStatus: "rejected",
        rejectedAt: new Date(),
        rejectedBy: req.user._id,
        rejectionReason: rejectionReason.trim(),
        isRejected: true,
      },
    },
    { new: true }
  );

  if (!problem) {
    throw new ApiError(404, "Issue not found");
  }

  await recordAuditLog({
    req,
    action: "problem_rejected",
    targetModel: "Problem",
    targetId: problem._id,
    summary: `Problem "${problem.title}" rejected`,
    details: { rejectionReason: rejectionReason.trim() },
  });

  if (problem.reportedBy) {
    await notifyUsers({
      recipientIds: [problem.reportedBy],
      senderId: req.user._id,
      type: "general",
      title: "Reported Problem Rejected",
      message: `Your reported problem "${problem.title}" was rejected. Reason: ${rejectionReason.trim()}`,
      relatedModel: "Problem",
      relatedId: problem._id,
      sendEmail: true,
      emailSubject: `Problem Rejected: ${problem.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, problem, "Issue rejected successfully"));
});


const getAllProblems = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const page = parsePositiveInt(req.query.page, 1);
  const limit = parsePositiveInt(req.query.limit, 20, 100);
  const skip = (page - 1) * limit;

  const filter = {};

  if (req.query.includeDeleted !== "true") {
    filter.isDeleted = false;
  }

  const status = queryString(req.query.status);
  if (status) filter.status = status;

  const verificationStatus = queryString(req.query.verificationStatus);
  if (verificationStatus) {
    if (!VERIFICATION_STATUSES.includes(verificationStatus)) {
      throw new ApiError(
        400,
        `verificationStatus must be one of: ${VERIFICATION_STATUSES.join(", ")}`
      );
    }
    filter.verificationStatus = verificationStatus;
  }

  if (req.query.isRejected === "true") filter.isRejected = true;
  if (req.query.isRejected === "false") filter.isRejected = { $ne: true };

  const search = queryString(req.query.search);
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ title: pattern }, { description: pattern }];
  }

  const sortBy = SORTABLE_FIELDS.includes(req.query.sortBy) ? req.query.sortBy : "createdAt";
  const sortOrder = req.query.order === "asc" ? 1 : -1;

  const [problems, total] = await Promise.all([
    Problem.find(filter)
      .sort({ [sortBy]: sortOrder, _id: -1 }) 
      .skip(skip)
      .limit(limit)
      .lean(),
    Problem.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        problems,
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      },
      "Problems fetched successfully"
    )
  );
});

const SEVERITY_LEVELS = ["low", "moderate", "high", "critical"];
const URGENCY_LEVELS = ["low", "moderate", "urgent", "emergency"];

const setSeverityUrgency = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const { severity, urgency } = req.body ?? {};

  if (typeof severity !== "string" || !SEVERITY_LEVELS.includes(severity.trim())) {
    throw new ApiError(400, `severity must be one of: ${SEVERITY_LEVELS.join(", ")}`);
  }
  if (typeof urgency !== "string" || !URGENCY_LEVELS.includes(urgency.trim())) {
    throw new ApiError(400, `urgency must be one of: ${URGENCY_LEVELS.join(", ")}`);
  }

  const problem = await Problem.findOneAndUpdate(
    { _id: problemId, isDeleted: false },
    { $set: { severity: severity.trim(), urgency: urgency.trim() } },
    { new: true, runValidators: true }
  );

  if (!problem) {
    throw new ApiError(404, "Problem not found");
  }

  await recordAuditLog({
    req,
    action: "problem_severity_updated",
    targetModel: "Problem",
    targetId: problem._id,
    summary: `Problem "${problem.title}" severity=${severity.trim()}, urgency=${urgency.trim()}`,
    details: { severity: severity.trim(), urgency: urgency.trim() },
  });

  return res
    .status(200)
    .json(new ApiResponse(200, problem, "Severity and urgency set successfully"));
});

const autoVerifyProblem = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const problem = await Problem.findOne({ _id: problemId, isDeleted: false });
  if (!problem) {
    throw new ApiError(404, "Problem not found");
  }

  const outcome = await verifyProblemWithAI(problem, { actorId: req.user._id, req });
  if (!outcome.applied) {
    throw new ApiError(502, outcome.message || "AI verification could not be completed");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, outcome.problem, "Problem evaluated by AI verification"));
});

const autoVerifyPendingBatch = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const limit = parsePositiveInt(req.body?.limit ?? req.query?.limit, 10, 25);
  const summary = await autoVerifyPendingProblems({
    actorId: req.user._id,
    req,
    limit,
  });

  return res
    .status(200)
    .json(new ApiResponse(200, summary, "Pending problems processed with AI verification"));
});

export {
  updateVerificationStatus,
  rejectProblem,
  getAllProblems,
  setSeverityUrgency,
  autoVerifyProblem,
  autoVerifyPendingBatch,
};