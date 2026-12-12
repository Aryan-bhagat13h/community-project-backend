import mongoose from "mongoose";
import fs from "fs/promises";
import { asyncHandler } from "../utils/async-handler.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { Project } from "../models/project.models.js";
import { Team } from "../models/team-models.js";
import { TestReport } from "../models/test-report.models.js";
import { FinalReport } from "../models/final-report.models.js";
import { FinalReportEvaluation } from "../models/final-report-evaluation.models.js";
import { uploadOnCloudinary, deleteFromCloudinary } from "../utils/cloudinary.js";
import { updateProjectLifecycle } from "../utils/project-lifecycle.js";
import { notifyUsers, getTeamMentorUserId } from "../utils/notification.service.js";

const ACTIVE_STATUSES = ["draft", "submitted", "under_review", "changes_requested", "approved"];
const EDITABLE_STATUSES = ["draft", "changes_requested"];
const DELETABLE_STATUSES = ["draft", "changes_requested", "rejected"];
const MAX_DOCUMENTS = 10;
const DOCUMENT_CATEGORIES = [
  "final_report_pdf",
  "presentation",
  "user_manual",
  "source_archive",
  "certificate",
  "other",
];

const text = (v) => (v === undefined || v === null ? undefined : String(v).trim());

const toList = (v, label, max) => {
  if (v === undefined || v === null) return [];
  const items = (Array.isArray(v) ? v : [v]).map((i) => String(i).trim()).filter(Boolean);
  if (items.length > max) {
    throw new ApiError(400, `${label} can have at most ${max} items`);
  }
  return items;
};

const isTeamMember = async (teamId, userId) => {
  const team = await Team.findById(teamId).select("leader teamMembers");
  if (!team) return { team: null, isMember: false, isLeader: false };
  const isLeader = team.leader.equals(userId);
  const member = isLeader || team.teamMembers.some((id) => id.equals(userId));
  return { team, isMember: member, isLeader };
};

const loadEditableFinalReport = async (req) => {
  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const report = await FinalReport.findOne({
    _id: finalReportId,
    isDeleted: { $ne: true },
  }).select("team reviewStatus documents");

  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const { isMember } = await isTeamMember(report.team, req.user._id);
  if (!isMember) {
    throw new ApiError(403, "Only team members can modify this final report");
  }

  if (!EDITABLE_STATUSES.includes(report.reviewStatus)) {
    throw new ApiError(
      409,
      "Final report can only be modified while it is a draft or needs changes"
    );
  }

  return report;
};

const createFinalReport = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { projectId } = req.params;
  if (!mongoose.isValidObjectId(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const project = await Project.findById(projectId).select("team status");
  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  const { isMember } = await isTeamMember(project.team, req.user._id);
  if (!isMember) {
    throw new ApiError(403, "Only members of this project's team can create a final report");
  }

  const existing = await FinalReport.exists({
    project: project._id,
    isDeleted: { $ne: true },
    reviewStatus: { $in: ACTIVE_STATUSES },
  });
  if (existing) {
    throw new ApiError(409, "This project already has an active or approved final report");
  }

  const body = req.body ?? {};
  const {
    title,
    executiveSummary,
    methodology,
    impactAnalysis,
    conclusion,
    repositoryUrl,
    demoUrl,
  } = body;

  if (!text(title)) {
    throw new ApiError(400, "Title is required");
  }

  const approvedTestReport = await TestReport.findOne({
    project: project._id,
    reviewStatus: "approved",
    isDeleted: { $ne: true },
  })
    .sort({ reviewedAt: -1 })
    .select("_id");

  const report = await FinalReport.create({
    project: project._id,
    team: project.team,
    submittedBy: req.user._id,
    approvedTestReport: approvedTestReport?._id,
    title: text(title),
    executiveSummary: text(executiveSummary),
    objectivesAchieved: toList(body.objectivesAchieved, "objectivesAchieved", 30),
    methodology: text(methodology),
    keyFindings: toList(body.keyFindings, "keyFindings", 30),
    impactAnalysis: text(impactAnalysis),
    challengesFaced: toList(body.challengesFaced, "challengesFaced", 30),
    futureScope: toList(body.futureScope, "futureScope", 30),
    conclusion: text(conclusion),
    repositoryUrl: text(repositoryUrl),
    demoUrl: text(demoUrl),
    statusHistory: [{ status: "draft", by: req.user._id, note: "Final report draft created" }],
  });

  return res
    .status(201)
    .json(new ApiResponse(201, report, "Final report draft created successfully"));
});

const updateFinalReport = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const report = await FinalReport.findOne({
    _id: finalReportId,
    isDeleted: { $ne: true },
  });
  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const { isMember } = await isTeamMember(report.team, req.user._id);
  if (!isMember) {
    throw new ApiError(403, "Only team members can update final reports");
  }

  if (!EDITABLE_STATUSES.includes(report.reviewStatus)) {
    throw new ApiError(409, "This final report cannot be edited right now");
  }

  const allowed = [
    "title",
    "executiveSummary",
    "objectivesAchieved",
    "methodology",
    "keyFindings",
    "impactAnalysis",
    "challengesFaced",
    "futureScope",
    "conclusion",
    "repositoryUrl",
    "demoUrl",
  ];

  let changed = false;
  for (const field of allowed) {
    if (req.body[field] !== undefined) {
      report[field] = req.body[field];
      changed = true;
    }
  }

  if (!changed) {
    throw new ApiError(400, "Send at least one field to update");
  }

  await report.save();

  return res
    .status(200)
    .json(new ApiResponse(200, report, "Final report updated successfully"));
});

const uploadFinalReportDocuments = asyncHandler(async (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];
  const uploaded = [];

  try {
    if (!req.user?._id) {
      throw new ApiError(401, "Unauthorized access");
    }
    if (files.length === 0) {
      throw new ApiError(400, "At least one document file is required");
    }

    const category = text(req.body?.category || req.query?.category) || "final_report_pdf";
    if (!DOCUMENT_CATEGORIES.includes(category)) {
      throw new ApiError(
        400,
        `Invalid document category. Must be one of: ${DOCUMENT_CATEGORIES.join(", ")}`
      );
    }

    const report = await loadEditableFinalReport(req);

    if (report.documents.length + files.length > MAX_DOCUMENTS) {
      throw new ApiError(400, `A final report can have at most ${MAX_DOCUMENTS} documents`);
    }

    for (const file of files) {
      const result = await uploadOnCloudinary(file.path);
      const url = result?.secure_url || result?.url;
      if (!url) {
        throw new ApiError(500, "Error occurred while uploading a document");
      }
      uploaded.push({
        url,
        publicId: result.public_id,
        resourceType: result.resource_type || "raw",
        name: file.originalname.slice(0, 150),
        category,
        uploadedBy: req.user._id,
        uploadedAt: new Date(),
      });
    }

    const updated = await FinalReport.findOneAndUpdate(
      {
        _id: report._id,
        reviewStatus: { $in: EDITABLE_STATUSES },
        [`documents.${MAX_DOCUMENTS - uploaded.length}`]: { $exists: false },
      },
      { $push: { documents: { $each: uploaded } } },
      { new: true }
    ).select("documents");

    if (!updated) {
      throw new ApiError(409, "The final report changed while uploading. Please try again");
    }

    return res
      .status(201)
      .json(new ApiResponse(201, updated.documents, "Documents uploaded successfully"));
  } catch (err) {
    await Promise.all(uploaded.map((u) => deleteFromCloudinary(u.publicId, u.resourceType)));
    throw err;
  } finally {
    await Promise.all(files.map((f) => fs.unlink(f.path).catch(() => {})));
  }
});

const deleteFinalReportDocument = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { documentId } = req.params;
  if (!mongoose.isValidObjectId(documentId)) {
    throw new ApiError(400, "Invalid document id");
  }

  const report = await loadEditableFinalReport(req);

  const doc = report.documents.id(documentId);
  if (!doc) {
    throw new ApiError(404, "Document not found");
  }

  if (report.reviewStatus !== "draft" && report.documents.length === 1) {
    throw new ApiError(
      409,
      "A submitted final report needs at least one document. Upload a new one first"
    );
  }

  const updated = await FinalReport.findOneAndUpdate(
    { _id: report._id, reviewStatus: { $in: EDITABLE_STATUSES } },
    { $pull: { documents: { _id: documentId } } },
    { new: true }
  ).select("documents");

  if (!updated) {
    throw new ApiError(409, "The final report changed while deleting. Please try again");
  }

  await deleteFromCloudinary(doc.publicId, doc.resourceType);

  return res
    .status(200)
    .json(new ApiResponse(200, updated.documents, "Document deleted successfully"));
});

const submitFinalReport = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const report = await FinalReport.findOne({
    _id: finalReportId,
    isDeleted: { $ne: true },
  });
  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const { isMember } = await isTeamMember(report.team, req.user._id);
  if (!isMember) {
    throw new ApiError(403, "Only team members can submit final reports");
  }

  if (report.reviewStatus === "changes_requested") {
    throw new ApiError(409, "Use the resubmit endpoint after making the requested changes");
  }
  if (report.reviewStatus !== "draft") {
    throw new ApiError(409, "Only draft final reports can be submitted");
  }

  report.reviewStatus = "submitted";
  report.statusHistory.push({ status: "submitted", by: req.user._id });

  await report.save();
  await updateProjectLifecycle(
    report.project,
    "final_report_submitted",
    req.user._id,
    "Team final report submitted for faculty evaluation"
  );

  const mentorUserId = await getTeamMentorUserId(report.team);
  if (mentorUserId) {
    await notifyUsers({
      recipientIds: [mentorUserId],
      senderId: req.user._id,
      type: "final_report_submitted",
      title: "New Final Report Submitted",
      message: `Final report "${report.title}" has been submitted for your evaluation.`,
      relatedModel: "FinalReport",
      relatedId: report._id,
      sendEmail: true,
      emailSubject: `Final Report Submitted: ${report.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, report, "Final report submitted successfully"));
});

const resubmitFinalReport = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const report = await FinalReport.findOne({
    _id: finalReportId,
    isDeleted: { $ne: true },
  });
  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const { isMember } = await isTeamMember(report.team, req.user._id);
  if (!isMember) {
    throw new ApiError(403, "Only team members can resubmit final reports");
  }

  if (report.reviewStatus !== "changes_requested") {
    throw new ApiError(409, "Only final reports with requested changes can be resubmitted");
  }

  const note = text(req.body?.note);
  report.reviewStatus = "submitted";
  report.statusHistory.push({
    status: "submitted",
    by: req.user._id,
    note: note || "Resubmitted after addressing requested changes",
  });

  await report.save();
  await updateProjectLifecycle(
    report.project,
    "final_report_submitted",
    req.user._id,
    "Team final report resubmitted for faculty evaluation"
  );

  const mentorUserId = await getTeamMentorUserId(report.team);
  if (mentorUserId) {
    await notifyUsers({
      recipientIds: [mentorUserId],
      senderId: req.user._id,
      type: "final_report_submitted",
      title: "Final Report Resubmitted",
      message: `Final report "${report.title}" has been resubmitted after addressing requested changes.`,
      relatedModel: "FinalReport",
      relatedId: report._id,
      sendEmail: true,
      emailSubject: `Final Report Resubmitted: ${report.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, report, "Final report resubmitted successfully"));
});

const getFinalReport = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const report = await FinalReport.findOne({
    _id: finalReportId,
    isDeleted: { $ne: true },
  })
    .select("-__v -isDeleted -deletedAt -deletedBy -deleteReason -documents.publicId")
    .populate("team", "name leader teamMembers")
    .populate("project", "projectName status completedAt")
    .populate("approvedTestReport", "title reviewStatus passRate")
    .populate("submittedBy", "fullname username")
    .populate("evaluator", "fullname username");

  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const { isMember } = await isTeamMember(report.team._id, req.user._id);
  if (!isMember) {
    throw new ApiError(403, "Only team members can view this final report");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, report, "Final report fetched successfully"));
});

const getMyFinalReports = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const teams = await Team.find({
    $or: [{ teamMembers: req.user._id }, { leader: req.user._id }],
  }).select("_id");

  const reports = await FinalReport.find({
    team: { $in: teams.map((t) => t._id) },
    isDeleted: { $ne: true },
  })
    .select("title reviewStatus finalScore finalGrade project submittedAt evaluatedAt updatedAt")
    .populate("project", "projectName status")
    .sort({ updatedAt: -1 });

  return res
    .status(200)
    .json(new ApiResponse(200, reports, "Final reports fetched successfully"));
});

const getFinalReportEvaluation = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const report = await FinalReport.findOne({
    _id: finalReportId,
    isDeleted: { $ne: true },
  })
    .select("title team reviewStatus evaluationFeedback finalScore finalGrade evaluatedAt statusHistory")
    .populate("statusHistory.by", "fullname username role");

  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const { isMember } = await isTeamMember(report.team, req.user._id);
  if (!isMember) {
    throw new ApiError(403, "Only team members can view this evaluation");
  }

  const evaluations = await FinalReportEvaluation.find({ finalReport: report._id })
    .sort({ round: -1 })
    .populate("evaluator", "fullname username");

  const [latestEvaluation, ...previousEvaluations] = evaluations;

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        title: report.title,
        reviewStatus: report.reviewStatus,
        requiresChanges: report.reviewStatus === "changes_requested",
        finalScore: report.finalScore ?? null,
        finalGrade: report.finalGrade ?? null,
        summaryFeedback: report.evaluationFeedback || null,
        latestEvaluation: latestEvaluation || null,
        previousEvaluations,
        statusHistory: report.statusHistory,
      },
      evaluations.length ? "Evaluation fetched successfully" : "No evaluation has been given yet"
    )
  );
});

const deleteFinalReport = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const reason = String(req.body?.deleteReason ?? "").trim();
  if (reason.length < 5) {
    throw new ApiError(400, "Deletion reason is required (at least 5 characters)");
  }
  if (reason.length > 500) {
    throw new ApiError(400, "Deletion reason cannot exceed 500 characters");
  }

  const report = await FinalReport.findOne({
    _id: finalReportId,
    isDeleted: { $ne: true },
  }).select("team reviewStatus");
  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const { isLeader } = await isTeamMember(report.team, req.user._id);
  if (!isLeader) {
    throw new ApiError(403, "Only the team leader can delete final reports");
  }

  if (!DELETABLE_STATUSES.includes(report.reviewStatus)) {
    throw new ApiError(
      409,
      `A final report cannot be deleted while it is ${report.reviewStatus.replace(/_/g, " ")}`
    );
  }

  const deleted = await FinalReport.findOneAndUpdate(
    {
      _id: report._id,
      isDeleted: { $ne: true },
      reviewStatus: { $in: DELETABLE_STATUSES },
    },
    {
      $set: {
        isDeleted: true,
        deletedAt: new Date(),
        deletedBy: req.user._id,
        deleteReason: reason,
      },
    },
    { new: true }
  ).select("title isDeleted deletedAt");

  if (!deleted) {
    throw new ApiError(409, "The final report changed while deleting. Please try again");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, deleted, "Final report deleted successfully"));
});

export {
  createFinalReport,
  updateFinalReport,
  uploadFinalReportDocuments,
  deleteFinalReportDocument,
  submitFinalReport,
  resubmitFinalReport,
  getFinalReport,
  getMyFinalReports,
  getFinalReportEvaluation,
  deleteFinalReport,
};
