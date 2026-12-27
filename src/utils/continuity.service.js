import crypto from "crypto";
import mongoose from "mongoose";
import {
  CONTINUITY_ALGORITHM_VERSION,
  MAX_LINEAGE_DEPTH,
  READINESS_WEIGHTS,
} from "../config/continuity.config.js";
import { ContinuationRequest } from "../models/continuation-request.models.js";
import { LessonLearned } from "../models/lesson-learned.models.js";
import { Problem } from "../models/problem.models.js";
import { ProgressUpdate } from "../models/progress-update.models.js";
import { Project } from "../models/project.models.js";
import { ProjectContinuity } from "../models/project-continuity.models.js";
import { ProjectHandover } from "../models/project-handover.models.js";
import { ProjectSnapshot } from "../models/project-snapshot.models.js";
import { SolutionAttempt } from "../models/solution-attempt.models.js";
import { TestReport } from "../models/test-report.models.js";
import {
  invalidateKnowledgeGraphCache,
  upsertGraphEdge,
  upsertKnowledgeNode,
} from "./knowledge-graph.service.js";
import { computeSkillCompatibility } from "./skill-compatibility.service.js";

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

function cleanList(arr = [], max = 20) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || "").trim()).filter(Boolean))].slice(0, max);
}

/**
 * Deterministic handover readiness assessment.
 * Measures documentation/transfer completeness — NOT project quality or scientific validity.
 */
export function computeHandoverReadiness(handover = {}) {
  const missingInformation = [];
  const recommendations = [];

  // 1. Documentation completeness (25%)
  let docPoints = 0;
  if (handover.projectOverview?.title && handover.projectOverview?.problemStatement) docPoints += 35;
  else missingInformation.push("Project overview / problem statement");
  if (Array.isArray(handover.objectives) && handover.objectives.length > 0) docPoints += 25;
  else missingInformation.push("Project objectives");
  if (Array.isArray(handover.documentationReferences) && handover.documentationReferences.length > 0) docPoints += 25;
  else recommendations.push("Add documentation references (design docs, README, API specs).");
  if (handover.mentorFeedback) docPoints += 15;

  // 2. Technical handover (25%)
  let techPoints = 0;
  if (handover.architectureSummary && handover.architectureSummary.length >= 20) techPoints += 30;
  else missingInformation.push("Architecture summary");
  if (Array.isArray(handover.technologyStack) && handover.technologyStack.length > 0) techPoints += 25;
  else missingInformation.push("Technology stack");
  if (Array.isArray(handover.repositoryReferences) && handover.repositoryReferences.length > 0) techPoints += 25;
  else recommendations.push("Add repository references so the next team can locate source code.");
  if (handover.installationInstructions) techPoints += 20;
  else recommendations.push("Document setup/installation instructions (without secret credentials).");

  // 3. Experimental knowledge (25%)
  let expPoints = 0;
  if (Array.isArray(handover.solutionAttemptReferences) && handover.solutionAttemptReferences.length > 0) expPoints += 35;
  else recommendations.push("Link documented solution attempts (including failed approaches).");
  if (Array.isArray(handover.testReportReferences) && handover.testReportReferences.length > 0) expPoints += 30;
  else recommendations.push("Link existing test reports.");
  if (Array.isArray(handover.lessonReferences) && handover.lessonReferences.length > 0) expPoints += 20;
  if (Array.isArray(handover.knownIssues) && handover.knownIssues.length > 0) expPoints += 15;

  // 4. Remaining work clarity (25%)
  let workPoints = 0;
  if (Array.isArray(handover.completedModules) && handover.completedModules.length > 0) workPoints += 25;
  if (Array.isArray(handover.incompleteModules) && handover.incompleteModules.length > 0) workPoints += 25;
  if (Array.isArray(handover.pendingTasks) && handover.pendingTasks.length > 0) workPoints += 30;
  else missingInformation.push("Pending tasks / remaining work backlog");
  if (Array.isArray(handover.recommendedNextSteps) && handover.recommendedNextSteps.length > 0) workPoints += 20;
  else recommendations.push("Add recommended next steps for the incoming team.");

  const factorScores = {
    documentation: Math.min(100, docPoints),
    technicalHandover: Math.min(100, techPoints),
    experimentalKnowledge: Math.min(100, expPoints),
    remainingWorkClarity: Math.min(100, workPoints),
  };

  const overallScore = Math.round(
    factorScores.documentation * READINESS_WEIGHTS.documentation +
      factorScores.technicalHandover * READINESS_WEIGHTS.technicalHandover +
      factorScores.experimentalKnowledge * READINESS_WEIGHTS.experimentalKnowledge +
      factorScores.remainingWorkClarity * READINESS_WEIGHTS.remainingWorkClarity
  );

  return {
    overallScore: Math.max(0, Math.min(100, overallScore)),
    factorScores,
    missingInformation: [...new Set(missingInformation)],
    recommendations: [...new Set(recommendations)],
  };
}

/**
 * Automatically extract existing project records into a structured draft ProjectHandover.
 * Never fabricates missing information.
 */
export async function buildHandoverDraftData(projectId, { continuityId = null, actorId } = {}) {
  const project = await Project.findById(projectId)
    .populate("problem", "title description category")
    .populate("team", "name leader teamMembers")
    .lean();

  if (!project) return null;

  const [attempts, testReports, lessons, progressUpdates] = await Promise.all([
    SolutionAttempt.find({ project: project._id, isDeleted: false })
      .select("_id attemptTitle outcomeStatus limitations failureReasons")
      .lean(),
    TestReport.find({ project: project._id })
      .select("_id title reviewStatus")
      .lean(),
    LessonLearned.find({ project: project._id, isDeleted: false })
      .select("_id title")
      .lean(),
    ProgressUpdate.find({ project: project._id })
      .select("title completedMilestones challenges nextSteps")
      .sort({ createdAt: -1 })
      .limit(10)
      .lean(),
  ]);

  const completedModules = cleanList(
    progressUpdates.flatMap((u) => u.completedMilestones || []),
    20
  );
  const knownIssues = cleanList(
    [
      ...progressUpdates.flatMap((u) => u.challenges || []),
      ...attempts.flatMap((a) => a.limitations || []),
    ],
    20
  );
  const recommendedNextSteps = cleanList(
    progressUpdates.flatMap((u) => u.nextSteps || []),
    15
  );

  const pendingTasks = recommendedNextSteps.map((step) => ({
    title: step.slice(0, 180),
    description: step,
    sourceReference: "progress_update",
    priority: "medium",
    status: "suggested",
    aiSuggested: false,
  }));

  const problemStatement = Array.isArray(project.problem?.description)
    ? project.problem.description.join(" ").slice(0, 1000)
    : String(project.problem?.title || "Not documented");

  const draft = {
    project: project._id,
    ...(continuityId ? { continuity: continuityId } : {}),
    projectOverview: {
      title: project.projectName,
      problemStatement,
      scope: project.projectDescription || "Not documented",
      academicYear: project.academicYear || "Not documented",
      originalTeamName: project.team?.name || "Not documented",
      mentorName: "Requires confirmation",
    },
    objectives: project.objective ? [project.objective] : [],
    architectureSummary: "",
    installationInstructions: "",
    envConfigNotes: "",
    technologyStack: cleanList(project.technologies, 20),
    repositoryReferences: [],
    documentationReferences: [],
    deploymentReferences: [],
    completedModules,
    incompleteModules: [],
    pendingTasks,
    knownIssues,
    solutionAttemptReferences: attempts.map((a) => a._id),
    testReportReferences: testReports.map((t) => t._id),
    lessonReferences: lessons.map((l) => l._id),
    evidenceReferences: [],
    resourceRequirements: [],
    recommendedNextSteps,
    mentorFeedback: "",
    contributionReferences: [
      {
        user: project.createdBy,
        team: project.team?._id || project.team,
        academicYear: project.academicYear || undefined,
        contributionArea: "Original Project Creator",
        description: `Created "${project.projectName}"`,
      },
    ],
    createdBy: actorId,
    reviewStatus: "draft",
  };

  draft.readiness = computeHandoverReadiness(draft);
  draft.sourceContentHash = hashValue({
    name: project.projectName,
    status: project.status,
    tech: project.technologies,
    attempts: attempts.length,
    tests: testReports.length,
    lessons: lessons.length,
  });

  return draft;
}

/**
 * Create an immutable versioned snapshot of a project's current state.
 */
export async function createProjectSnapshotDoc(projectId, { reason = "manual_snapshot", actorId } = {}) {
  const project = await Project.findById(projectId).lean();
  if (!project) return null;

  const [latestSnap, attempts, testReports, lessons, progress] = await Promise.all([
    ProjectSnapshot.findOne({ project: project._id }).sort({ version: -1 }).select("version").lean(),
    SolutionAttempt.find({ project: project._id, isDeleted: false })
      .select("_id limitations")
      .lean(),
    TestReport.find({ project: project._id }).select("_id").lean(),
    LessonLearned.find({ project: project._id, isDeleted: false }).select("_id").lean(),
    ProgressUpdate.find({ project: project._id })
      .select("completedMilestones challenges")
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),
  ]);

  const nextVersion = (latestSnap?.version || 0) + 1;

  return ProjectSnapshot.create({
    project: project._id,
    version: nextVersion,
    reason,
    projectStatus: project.status,
    technologies: project.technologies || [],
    completedModules: cleanList(progress.flatMap((p) => p.completedMilestones || [])),
    pendingModules: [],
    knownLimitations: cleanList(
      [
        ...progress.flatMap((p) => p.challenges || []),
        ...attempts.flatMap((a) => a.limitations || []),
      ],
      20
    ),
    progressSummary: progress[0]?.title || project.status,
    attemptReferences: attempts.map((a) => a._id),
    testReportReferences: testReports.map((t) => t._id),
    lessonReferences: lessons.map((l) => l._id),
    immutable: true,
    createdBy: actorId,
  });
}

/**
 * Compare two snapshots or two project generations deterministically.
 */
export function compareSnapshots(prevSnap, currSnap) {
  const diffList = (prev = [], curr = []) => {
    const pSet = new Set(prev.map((v) => String(v)));
    const cSet = new Set(curr.map((v) => String(v)));
    return {
      added: curr.filter((v) => !pSet.has(String(v))),
      removed: prev.filter((v) => !cSet.has(String(v))),
      retained: curr.filter((v) => pSet.has(String(v))),
    };
  };

  return {
    previousVersion: prevSnap?.version ?? null,
    currentVersion: currSnap?.version ?? null,
    technologies: diffList(prevSnap?.technologies || [], currSnap?.technologies || []),
    completedModules: diffList(prevSnap?.completedModules || [], currSnap?.completedModules || []),
    limitations: diffList(prevSnap?.knownLimitations || [], currSnap?.knownLimitations || []),
    newAttemptsCount: Math.max(
      0,
      (currSnap?.attemptReferences?.length || 0) - (prevSnap?.attemptReferences?.length || 0)
    ),
    newTestReportsCount: Math.max(
      0,
      (currSnap?.testReportReferences?.length || 0) - (prevSnap?.testReportReferences?.length || 0)
    ),
    newLessonsCount: Math.max(
      0,
      (currSnap?.lessonReferences?.length || 0) - (prevSnap?.lessonReferences?.length || 0)
    ),
    note: "Comparison reflects documented metadata differences, not unverified performance gains.",
  };
}

/**
 * Sync project lineage into Stage 4 Knowledge Graph.
 */
export async function syncContinuityToKnowledgeGraph(sourceProject, childProject, handoverId = null) {
  if (!sourceProject?._id || !childProject?._id) return;

  const [srcNode, childNode] = await Promise.all([
    upsertKnowledgeNode({
      nodeType: "project",
      entityId: sourceProject._id,
      entityModel: "Project",
      name: sourceProject.projectName,
      metadata: { status: sourceProject.status, academicYear: sourceProject.academicYear },
    }),
    upsertKnowledgeNode({
      nodeType: "continuation_project",
      entityId: childProject._id,
      entityModel: "Project",
      name: childProject.projectName,
      metadata: {
        status: childProject.status,
        lineageDepth: childProject.lineageDepth,
        academicYear: childProject.academicYear,
      },
    }),
  ]);

  if (srcNode && childNode) {
    await upsertGraphEdge({
      sourceNodeId: childNode._id,
      targetNodeId: srcNode._id,
      relationshipType: "CONTINUES",
      relationshipScope: "attribute",
      strength: 1,
      confidence: 1,
      evidence: [`Continuation project "${childProject.projectName}" continues "${sourceProject.projectName}".`],
      explanation: "Approved project continuation lineage.",
      generationMethod: "metadata",
      validationStatus: "verified",
    });

    await upsertGraphEdge({
      sourceNodeId: childNode._id,
      targetNodeId: srcNode._id,
      relationshipType: "DERIVED_FROM",
      relationshipScope: "attribute",
      strength: 1,
      confidence: 1,
      evidence: handoverId ? [`Inherited handover package ${String(handoverId)}.`] : ["Derived via continuation approval."],
      explanation: "Derived from parent project snapshot.",
      generationMethod: "metadata",
      validationStatus: "verified",
    });
  }

  invalidateKnowledgeGraphCache();
}

/**
 * Idempotent continuation project creation when a ContinuationRequest is approved.
 */
export async function createContinuationProjectFromRequest(reqDoc, continuityDoc, actorId) {
  if (reqDoc.createdContinuationProject) {
    return Project.findById(reqDoc.createdContinuationProject);
  }

  const sourceProject = await Project.findById(reqDoc.sourceProject).lean();
  if (!sourceProject) return null;

  const rootId = sourceProject.rootProject || sourceProject._id;
  const depth = Math.min(MAX_LINEAGE_DEPTH, (sourceProject.lineageDepth || 0) + 1);

  // Ensure team does not hit unique {team, problem} constraint if continuing same problem on a new team
  let existingSameTeam = await Project.findOne({
    team: reqDoc.requestingTeam,
    problem: sourceProject.problem,
  });
  if (existingSameTeam) {
    reqDoc.createdContinuationProject = existingSameTeam._id;
    await reqDoc.save();
    return existingSameTeam;
  }

  const childProject = await Project.create({
    projectName: `${sourceProject.projectName} (Cont. v${depth})`.slice(0, 100),
    projectDescription: reqDoc.continuationProposal.slice(0, 2000),
    objective: sourceProject.objective,
    expectedSolution: reqDoc.expectedOutcomes || sourceProject.expectedSolution,
    technologies: sourceProject.technologies,
    estimatedDuration: sourceProject.estimatedDuration,
    problem: sourceProject.problem,
    team: reqDoc.requestingTeam,
    createdBy: reqDoc.requestedBy,
    status: "planning",
    parentProject: sourceProject._id,
    rootProject: rootId,
    continuationRequest: reqDoc._id,
    inheritedHandover: continuityDoc.handoverPackage || undefined,
    lineageDepth: depth,
    academicYear: new Date().getFullYear() + "-" + String((new Date().getFullYear() + 1) % 100),
  });

  reqDoc.createdContinuationProject = childProject._id;
  await reqDoc.save();

  continuityDoc.activeContinuation = childProject._id;
  continuityDoc.continuityStatus = "continuation_active";
  await continuityDoc.save();

  await createProjectSnapshotDoc(sourceProject._id, {
    reason: "continuation_initiated",
    actorId,
  }).catch(() => {});

  await syncContinuityToKnowledgeGraph(
    sourceProject,
    childProject,
    continuityDoc.handoverPackage
  ).catch(() => {});

  return childProject;
}

/**
 * Retrieve cycle-safe project lineage (ancestors + descendants up to MAX_LINEAGE_DEPTH).
 */
export async function getProjectLineage(projectId) {
  const current = await Project.findById(projectId)
    .populate("team", "name")
    .select("projectName status academicYear lineageDepth parentProject rootProject inheritedHandover createdAt team")
    .lean();

  if (!current) return null;

  const rootId = current.rootProject || current._id;
  const family = await Project.find({
    $or: [{ _id: rootId }, { rootProject: rootId }, { parentProject: current._id }],
  })
    .populate("team", "name")
    .select("projectName status academicYear lineageDepth parentProject rootProject inheritedHandover createdAt team")
    .sort({ lineageDepth: 1, createdAt: 1 })
    .limit(30)
    .lean();

  return {
    rootProjectId: String(rootId),
    currentProjectId: String(current._id),
    algorithmVersion: CONTINUITY_ALGORITHM_VERSION,
    generations: family.map((p) => ({
      projectId: String(p._id),
      projectName: p.projectName,
      teamName: p.team?.name || "Team",
      status: p.status,
      academicYear: p.academicYear || null,
      lineageDepth: p.lineageDepth || 0,
      parentProjectId: p.parentProject ? String(p.parentProject) : null,
      inheritedHandoverId: p.inheritedHandover ? String(p.inheritedHandover) : null,
      isCurrent: String(p._id) === String(current._id),
      createdAt: p.createdAt,
    })),
  };
}

/**
 * Rank available ProjectContinuity listings against a student's skills & profile.
 */
export function scoreContinuationMatch(studentSkills = [], continuityDoc) {
  const skillRes = computeSkillCompatibility({
    studentSkills,
    requiredSkills: continuityDoc.preferredSkills || [],
    optionalSkills: continuityDoc.sourceProject?.technologies || [],
  });
  const readiness = continuityDoc.readinessScore || 0;
  const skillScore = skillRes.available ? skillRes.score * 100 : 50;
  const compatibilityScore = Math.round(skillScore * 0.7 + readiness * 0.3);

  return {
    compatibilityScore: Math.max(0, Math.min(100, compatibilityScore)),
    matchedSkills: skillRes.matchedSkills,
    missingSkills: skillRes.missingRequiredSkills,
    readinessScore: readiness,
    explanation: `Matches ${skillRes.matchedSkills.length} preferred skill(s); handover readiness is ${readiness}%.`,
  };
}
