import { Problem } from "../models/problem.models.js";
import { generateGeminiJson } from "./gemini.service.js";
import { recordAuditLog } from "./audit-log.service.js";
import { notifyUsers } from "./notification.service.js";
import { invalidateRecommendationCache } from "./recommendation.service.js";

const AUTO_VERIFY_CONFIDENCE_THRESHOLD = 70;

const VALID_SEVERITIES = ["low", "moderate", "high", "critical"];
const VALID_URGENCIES = ["low", "moderate", "urgent", "emergency"];
const VALID_DECISIONS = ["verified", "needs_revision", "rejected", "under_review"];

const VERIFICATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    decision: { type: "STRING" },
    confidence: { type: "INTEGER" },
    severity: { type: "STRING" },
    urgency: { type: "STRING" },
    skills: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    reason: { type: "STRING" },
  },
  required: ["decision", "confidence", "severity", "urgency", "skills", "reason"],
};

function cleanSkills(arr) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((s) => String(s || "").trim()).filter(Boolean))].slice(0, 8);
}

/**
 * Evaluate a submitted Problem using Gemini AI and automatically update
 * verificationStatus, severity, urgency, and assessed skills when confidence >= 70.
 * Never throws; on AI failure or low confidence, leaves the problem for manual admin review.
 */
export async function verifyProblemWithAI(problemDoc, { actorId, req = null } = {}) {
  if (!problemDoc?._id) {
    return { applied: false, reason: "missing_problem" };
  }

  const promptPayload = {
    title: problemDoc.title,
    description: problemDoc.description || [],
    category: problemDoc.category,
    subCategory: problemDoc.subCategory || [],
    problemType: problemDoc.problemType,
    currentSituation: problemDoc.currentSituation || [],
    expectedOutcome: problemDoc.expectedOutcome || [],
    locationType: problemDoc.locationType,
    isPopulationAffected: Boolean(problemDoc.isPopulationAffected),
    approxNoPeopleAffected: problemDoc.approxNoPeopleAffected || 0,
    affectedGroups: problemDoc.affectedGroups || [],
    impact: problemDoc.impact || {},
    hasPhotoEvidence: Boolean(problemDoc.problemPhoto),
    hasVideoEvidence: Boolean(problemDoc.problemVideo),
  };

  const systemInstruction =
    "You are an automated problem moderator for SolveSphere, a community problem-solving platform where real-world civic, environmental, infrastructure, health, education, and technology problems are solved by engineering students. " +
    "Evaluate the submitted problem report for legitimacy, clarity, safety, and actionability. " +
    "Choose decision from: 'verified' (clear, genuine, actionable community or technical problem), " +
    "'needs_revision' (legitimate intent but vague, missing details, or unclear outcome), " +
    "'rejected' (spam, gibberish, abusive, promotional, or completely non-actionable), " +
    "'under_review' (ambiguous or sensitive edge case requiring human admin review). " +
    "Assess severity ('low', 'moderate', 'high', 'critical'), urgency ('low', 'moderate', 'urgent', 'emergency'), " +
    "up to 8 relevant technical/domain skills needed to solve it, confidence (0-100), and a concise 1-2 sentence reason.";

  const aiResult = await generateGeminiJson({
    systemInstruction,
    prompt: JSON.stringify(promptPayload),
    responseSchema: VERIFICATION_RESPONSE_SCHEMA,
    temperature: 0.1,
  });

  if (!aiResult.ok) {
    return {
      applied: false,
      reason: aiResult.reason,
      message: aiResult.message,
    };
  }

  const raw = aiResult.data || {};
  const decision = VALID_DECISIONS.includes(raw.decision) ? raw.decision : "under_review";
  const rawConf = Number(raw.confidence);
  const confidence = Number.isFinite(rawConf)
    ? Math.max(0, Math.min(100, Math.round(rawConf)))
    : 0;
  const severity = VALID_SEVERITIES.includes(raw.severity)
    ? raw.severity
    : problemDoc.severity || "low";
  const urgency = VALID_URGENCIES.includes(raw.urgency)
    ? raw.urgency
    : problemDoc.urgency || "low";
  const skills = cleanSkills(raw.skills);
  const reason =
    typeof raw.reason === "string" && raw.reason.trim()
      ? raw.reason.trim().slice(0, 480)
      : "Evaluated by AI moderation.";

  const confidentAutoAction =
    confidence >= AUTO_VERIFY_CONFIDENCE_THRESHOLD &&
    ["verified", "rejected", "needs_revision"].includes(decision);

  const nextStatus = confidentAutoAction ? decision : "under_review";

  const updateSet = {
    verificationStatus: nextStatus,
    severity,
    urgency,
    ...(skills.length > 0 ? { skills } : {}),
    aiVerification: {
      reviewed: true,
      decision: nextStatus,
      confidence,
      reason,
      model: aiResult.model,
      reviewedAt: new Date(),
    },
  };

  if (nextStatus === "rejected") {
    updateSet.isRejected = true;
    updateSet.rejectedAt = new Date();
    updateSet.rejectionReason = reason;
    if (actorId) updateSet.rejectedBy = actorId;
  } else {
    updateSet.isRejected = false;
  }

  const updated = await Problem.findByIdAndUpdate(
    problemDoc._id,
    { $set: updateSet },
    { new: true }
  );

  if (!updated) {
    return { applied: false, reason: "not_found" };
  }

  if (nextStatus === "verified") {
    invalidateRecommendationCache();
  }

  const auditActor = actorId || updated.reportedBy;
  if (auditActor) {
    await recordAuditLog({
      req,
      actorId: auditActor,
      action:
        nextStatus === "verified"
          ? "problem_verified"
          : nextStatus === "rejected"
            ? "problem_rejected"
            : "problem_status_updated",
      targetModel: "Problem",
      targetId: updated._id,
      summary: `[AI Auto-Verification] Problem "${updated.title}" marked as ${nextStatus} (${confidence}% confidence)`,
      details: {
        automatedBy: "gemini-ai",
        model: aiResult.model,
        verificationStatus: nextStatus,
        confidence,
        severity,
        urgency,
        reason,
      },
    }).catch(() => {});
  }

  if (updated.reportedBy && ["verified", "rejected", "needs_revision"].includes(nextStatus)) {
    const label = nextStatus.replace(/_/g, " ");
    await notifyUsers({
      recipientIds: [updated.reportedBy],
      senderId: actorId || undefined,
      type: "general",
      title: `Problem Auto-Verification: ${label}`,
      message: `Your reported problem "${updated.title}" was automatically reviewed and marked as "${label}". ${reason}`,
      relatedModel: "Problem",
      relatedId: updated._id,
      sendEmail: true,
      emailSubject: `Problem Verification Update: ${updated.title}`,
    }).catch(() => {});
  }

  return {
    applied: true,
    problem: updated,
    aiVerification: updated.aiVerification,
  };
}

/**
 * Batch-process pending problems for admins.
 */
export async function autoVerifyPendingProblems({ actorId, req = null, limit = 10 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 10, 1), 25);
  const pending = await Problem.find({
    isDeleted: false,
    verificationStatus: "pending",
  })
    .sort({ createdAt: 1 })
    .limit(safeLimit);

  const results = [];
  for (const problem of pending) {
    const outcome = await verifyProblemWithAI(problem, { actorId, req });
    results.push({
      problemId: String(problem._id),
      title: problem.title,
      applied: outcome.applied,
      verificationStatus: outcome.problem?.verificationStatus || problem.verificationStatus,
      confidence: outcome.aiVerification?.confidence ?? null,
      reason: outcome.aiVerification?.reason || outcome.message || null,
    });
  }

  return {
    processed: results.length,
    results,
  };
}
