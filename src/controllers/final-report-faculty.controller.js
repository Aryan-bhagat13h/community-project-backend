import mongoose from "mongoose";
import { asyncHandler } from "../utils/async-handler.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { Profile } from "../models/profile.models.js";
import { FacultyProfile } from "../models/faculty-profile.models.js";
import { FinalReport } from "../models/final-report.models.js";
import { FinalReportEvaluation } from "../models/final-report-evaluation.models.js";
import { updateProjectLifecycle } from "../utils/project-lifecycle.js";
import { notifyUsers, getTeamRecipientIds } from "../utils/notification.service.js";

const MENTOR_VISIBLE = ["submitted", "under_review", "changes_requested", "approved", "rejected"];
const REVIEWABLE = ["submitted", "under_review"];

const cleanList = (v) =>
  Array.isArray(v) ? v.map((i) => String(i).trim()).filter(Boolean) : [];

const getMentoredTeamIds = async (userId) => {
  const profile = await Profile.findOne({
    user: userId,
    roleProfileModel: "FacultyProfile",
  }).select("roleProfile");
  if (!profile?.roleProfile) return [];

  const faculty = await FacultyProfile.findOne({
    _id: profile.roleProfile,
    verificationStatus: "verified",
    isRequested: true,
    isRequestAccepted: true,
  }).select("requestedBy");

  return faculty?.requestedBy ? [faculty.requestedBy] : [];
};

const loadReportToEvaluate = async (req) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const teamIds = await getMentoredTeamIds(req.user._id);
  const report = await FinalReport.findOne({
    _id: finalReportId,
    $or: [{ team: { $in: teamIds } }, { evaluator: req.user._id }],
    reviewStatus: { $in: MENTOR_VISIBLE },
    isDeleted: { $ne: true },
  }).select("team project reviewStatus");

  if (!report) {
    throw new ApiError(404, "Final report not found");
  }
  if (!REVIEWABLE.includes(report.reviewStatus)) {
    throw new ApiError(
      409,
      `This final report is already ${report.reviewStatus.replace(/_/g, " ")}`
    );
  }
  return report;
};

const saveFinalEvaluation = async (req, res, decision, message) => {
  const report = await loadReportToEvaluate(req);
  const body = req.body ?? {};

  const feedback = String(body.feedback ?? "").trim();
  const round = (await FinalReportEvaluation.countDocuments({ finalReport: report._id })) + 1;

  let evaluation;
  try {
    evaluation = await FinalReportEvaluation.create({
      finalReport: report._id,
      project: report.project,
      evaluator: req.user._id,
      round,
      decision,
      completenessScore: body.completenessScore,
      technicalDepthScore: body.technicalDepthScore,
      impactScore: body.impactScore,
      documentationScore: body.documentationScore,
      presentationScore: body.presentationScore,
      grade: body.grade,
      feedback: feedback || undefined,
      suggestions: cleanList(body.suggestions),
      requiredChanges: decision === "changes_requested" ? cleanList(body.requiredChanges) : [],
    });
  } catch (err) {
    if (err.code === 11000) {
      throw new ApiError(409, "This final report was just evaluated by someone else");
    }
    throw err;
  }

  const set = {
    reviewStatus: decision,
    evaluator: req.user._id,
    evaluatedAt: new Date(),
    finalScore: evaluation.overallScore,
    finalGrade: evaluation.grade,
  };
  const historyEntry = {
    status: decision,
    at: new Date(),
    by: req.user._id,
    ...(evaluation.feedback ? { note: evaluation.feedback } : {}),
  };
  const update = evaluation.feedback
    ? { $set: { ...set, evaluationFeedback: evaluation.feedback }, $push: { statusHistory: historyEntry } }
    : { $set: set, $unset: { evaluationFeedback: "" }, $push: { statusHistory: historyEntry } };

  const updated = await FinalReport.findOneAndUpdate(
    { _id: report._id, reviewStatus: { $in: REVIEWABLE } },
    update,
    { new: true }
  ).select("title reviewStatus evaluator evaluatedAt evaluationFeedback finalScore finalGrade");

  if (!updated) {
    await FinalReportEvaluation.deleteOne({ _id: evaluation._id });
    throw new ApiError(409, "The final report changed while saving evaluation. Please reload");
  }

  if (decision === "approved") {
    await updateProjectLifecycle(
      report.project,
      "completed",
      req.user._id,
      `Final report approved with grade ${evaluation.grade} (${evaluation.overallScore}/5)`
    );
  } else if (decision === "changes_requested") {
    await updateProjectLifecycle(
      report.project,
      "testing_approved",
      req.user._id,
      "Final report revisions requested by faculty"
    );
  } else if (decision === "rejected") {
    await updateProjectLifecycle(
      report.project,
      "on_hold",
      req.user._id,
      "Final report rejected by faculty"
    );
  }

  const finalNotifMap = {
    approved: { type: "final_report_approved", label: "Approved" },
    changes_requested: { type: "final_report_changes_requested", label: "Changes Requested" },
    rejected: { type: "final_report_rejected", label: "Rejected" },
  };
  const teamRecipients = await getTeamRecipientIds(report.team);
  if (teamRecipients.length > 0 && finalNotifMap[decision]) {
    await notifyUsers({
      recipientIds: teamRecipients,
      senderId: req.user._id,
      type: finalNotifMap[decision].type,
      title: `Final Report ${finalNotifMap[decision].label}`,
      message: `Final report "${updated.title}" has been marked: ${finalNotifMap[decision].label} (Grade: ${evaluation.grade}).${evaluation.feedback ? ` Feedback: ${evaluation.feedback}` : ""}`,
      relatedModel: "FinalReport",
      relatedId: updated._id,
      sendEmail: true,
      emailSubject: `Final Report ${finalNotifMap[decision].label}: ${updated.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { report: updated, evaluation }, message));
};

const getAssignedFinalReports = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const teamIds = await getMentoredTeamIds(req.user._id);
  const filter = {
    $or: [{ team: { $in: teamIds } }, { evaluator: req.user._id }],
    reviewStatus: { $in: MENTOR_VISIBLE },
    isDeleted: { $ne: true },
  };

  if (req.query.status) {
    const status = String(req.query.status);
    if (!MENTOR_VISIBLE.includes(status)) {
      throw new ApiError(400, "Invalid status filter");
    }
    filter.reviewStatus = status;
  }

  const reports = await FinalReport.find(filter)
    .select(
      "title reviewStatus finalScore finalGrade project team submittedBy submittedAt evaluatedAt updatedAt"
    )
    .populate("project", "projectName status")
    .populate("team", "name")
    .populate("submittedBy", "fullname username")
    .sort({ updatedAt: -1 });

  return res
    .status(200)
    .json(new ApiResponse(200, reports, "Assigned final reports fetched successfully"));
});

const getFinalReportDetails = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const teamIds = await getMentoredTeamIds(req.user._id);
  const report = await FinalReport.findOne({
    _id: finalReportId,
    $or: [{ team: { $in: teamIds } }, { evaluator: req.user._id }],
    reviewStatus: { $in: MENTOR_VISIBLE },
    isDeleted: { $ne: true },
  })
    .select("-__v -isDeleted -deletedAt -deletedBy -deleteReason -documents.publicId")
    .populate("project", "projectName status completedAt")
    .populate("team", "name")
    .populate("approvedTestReport", "title reviewStatus passRate")
    .populate("submittedBy", "fullname username email")
    .populate("evaluator", "fullname username");

  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const evaluations = await FinalReportEvaluation.find({ finalReport: report._id })
    .sort({ round: 1 })
    .populate("evaluator", "fullname username");

  return res
    .status(200)
    .json(
      new ApiResponse(200, { report, evaluations }, "Final report details fetched successfully")
    );
});

const startFinalReportReview = asyncHandler(async (req, res) => {
  const report = await loadReportToEvaluate(req);

  if (report.reviewStatus === "under_review") {
    return res
      .status(200)
      .json(new ApiResponse(200, { reviewStatus: "under_review" }, "Review already in progress"));
  }

  const updated = await FinalReport.findOneAndUpdate(
    { _id: report._id, reviewStatus: "submitted" },
    {
      $set: { reviewStatus: "under_review", evaluator: req.user._id },
      $push: { statusHistory: { status: "under_review", at: new Date(), by: req.user._id } },
    },
    { new: true }
  ).select("title reviewStatus evaluator");

  if (!updated) {
    throw new ApiError(409, "The final report changed. Please reload and try again");
  }

  return res.status(200).json(new ApiResponse(200, updated, "Final report review started"));
});

const evaluateFinalReport = asyncHandler(async (req, res) => {
  const decision = String(req.body?.decision ?? "").trim();
  const messages = {
    approved: "Final report approved and project marked completed",
    changes_requested: "Revisions requested on final report",
    rejected: "Final report rejected",
  };
  if (!messages[decision]) {
    throw new ApiError(
      400,
      "decision must be one of: approved, changes_requested, rejected"
    );
  }
  return saveFinalEvaluation(req, res, decision, messages[decision]);
});

const approveFinalReport = asyncHandler(async (req, res) =>
  saveFinalEvaluation(req, res, "approved", "Final report approved and project marked completed")
);

const requestFinalReportChanges = asyncHandler(async (req, res) =>
  saveFinalEvaluation(req, res, "changes_requested", "Revisions requested on final report")
);

const rejectFinalReport = asyncHandler(async (req, res) =>
  saveFinalEvaluation(req, res, "rejected", "Final report rejected")
);

const getFinalReportEvaluationHistory = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { finalReportId } = req.params;
  if (!mongoose.isValidObjectId(finalReportId)) {
    throw new ApiError(400, "Invalid final report id");
  }

  const teamIds = await getMentoredTeamIds(req.user._id);
  const report = await FinalReport.findOne({
    _id: finalReportId,
    $or: [{ team: { $in: teamIds } }, { evaluator: req.user._id }],
    reviewStatus: { $in: MENTOR_VISIBLE },
    isDeleted: { $ne: true },
  }).select("title reviewStatus finalScore finalGrade statusHistory");

  if (!report) {
    throw new ApiError(404, "Final report not found");
  }

  const evaluations = await FinalReportEvaluation.find({ finalReport: report._id })
    .sort({ round: 1 })
    .populate("evaluator", "fullname username");

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        title: report.title,
        currentStatus: report.reviewStatus,
        finalScore: report.finalScore ?? null,
        finalGrade: report.finalGrade ?? null,
        totalRounds: evaluations.length,
        evaluations,
        statusHistory: report.statusHistory,
      },
      evaluations.length ? "Evaluation history fetched successfully" : "No evaluations yet"
    )
  );
});

export {
  getAssignedFinalReports,
  getFinalReportDetails,
  startFinalReportReview,
  evaluateFinalReport,
  approveFinalReport,
  requestFinalReportChanges,
  rejectFinalReport,
  getFinalReportEvaluationHistory,
};
