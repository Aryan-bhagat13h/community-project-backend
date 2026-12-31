import {
  FEASIBILITY_ALGORITHM_VERSION,
  FEASIBILITY_WEIGHTS,
  interpretFeasibilityScore,
  MATCH_WEIGHTS,
  PROFICIENCY_RANK,
  TEAM_FORMATION_ALGORITHM_VERSION,
} from "../config/team-feasibility.config.js";
import { Profile } from "../models/profile.models.js";
import { Project } from "../models/project.models.js";
import { SolutionAttempt } from "../models/solution-attempt.models.js";
import { StudentProfile } from "../models/student-profile.models.js";
import { Team } from "../models/team-models.js";
import { User } from "../models/user.models.js";
import { normalizeSkillName } from "./skill-compatibility.service.js";

const IMPORTANCE_WEIGHT = {
  critical: 3,
  important: 2,
  optional: 1,
};

function tokenizeSet(items = []) {
  const out = new Set();
  for (const item of items) {
    const clean = String(item || "").toLowerCase().trim();
    if (!clean) continue;
    out.add(clean);
    for (const tok of clean.split(/[^a-z0-9+]+/)) {
      if (tok.length >= 2) out.add(tok);
    }
  }
  return out;
}

function overlapRatio(aItems = [], bItems = []) {
  const aSet = tokenizeSet(aItems);
  const bSet = tokenizeSet(bItems);
  if (aSet.size === 0 || bSet.size === 0) return null;
  let hits = 0;
  for (const tok of bSet) {
    if (aSet.has(tok)) hits += 1;
  }
  return Math.min(1, hits / bSet.size);
}

/**
 * Deterministic weighted team skill coverage analysis.
 * Accounts for skill importance (critical/important/optional) AND proficiency rank.
 */
export function computeTeamSkillCoverage(requiredSkills = [], memberCapabilities = []) {
  if (!Array.isArray(requiredSkills) || requiredSkills.length === 0) {
    return {
      available: false,
      weightedCoveragePercent: null,
      covered: [],
      partial: [],
      missing: [],
      criticalMissing: [],
      redundantSkills: [],
      recommendations: ["Define structured problem requirements to evaluate team skill coverage."],
    };
  }

  // Map normalized skill -> list of { levelRank, verificationStatus }
  const teamSkillMap = new Map();
  for (const cap of memberCapabilities) {
    for (const sk of cap.skills || []) {
      const norm = normalizeSkillName(sk.name);
      if (!norm) continue;
      const rank = PROFICIENCY_RANK[sk.level] || 2;
      const existing = teamSkillMap.get(norm) || [];
      existing.push({
        rank,
        level: sk.level || "intermediate",
        verificationStatus: sk.verificationStatus || "self_reported",
      });
      teamSkillMap.set(norm, existing);
    }
  }

  let totalWeight = 0;
  let earnedWeight = 0;
  const covered = [];
  const partial = [];
  const missing = [];
  const criticalMissing = [];
  const redundantSkills = [];

  for (const req of requiredSkills) {
    const norm = normalizeSkillName(req.name);
    if (!norm) continue;
    const imp = req.importance || "important";
    const w = IMPORTANCE_WEIGHT[imp] || 2;
    const minRank = PROFICIENCY_RANK[req.minLevel] || 2;
    totalWeight += w;

    const holders = teamSkillMap.get(norm) || [];
    if (holders.length === 0) {
      missing.push({ name: req.name, importance: imp, minLevel: req.minLevel || "intermediate" });
      if (imp === "critical") criticalMissing.push(req.name);
      continue;
    }

    const bestRank = Math.max(...holders.map((h) => h.rank));
    const verified = holders.some((h) => h.verificationStatus !== "self_reported");
    if (bestRank >= minRank) {
      earnedWeight += w;
      covered.push({ name: req.name, importance: imp, holderCount: holders.length, verified });
    } else {
      earnedWeight += w * 0.5;
      partial.push({
        name: req.name,
        importance: imp,
        minLevel: req.minLevel || "intermediate",
        bestAvailableRank: bestRank,
        holderCount: holders.length,
      });
    }

    if (holders.length >= 3 && memberCapabilities.length >= 3) {
      redundantSkills.push({ name: req.name, holderCount: holders.length });
    }
  }

  const weightedCoveragePercent =
    totalWeight > 0 ? Math.round((earnedWeight / totalWeight) * 100) : null;

  const recommendations = [];
  for (const cm of criticalMissing.slice(0, 4)) {
    recommendations.push(`Invite a student with "${cm}" experience or request faculty mentorship.`);
  }
  for (const p of partial.slice(0, 3)) {
    recommendations.push(`Strengthen "${p.name}" capability (currently below required ${p.minLevel} level).`);
  }

  return {
    available: true,
    weightedCoveragePercent,
    covered,
    partial,
    missing,
    criticalMissing,
    redundantSkills,
    recommendations,
  };
}

/**
 * Deterministic multi-factor candidate match scoring (independent of Gemini).
 * Never uses sensitive personal attributes.
 */
export function scoreCandidateMatch({
  candidate,
  requirements,
  problem,
  existingTeamCoverage = null,
  weights = MATCH_WEIGHTS,
}) {
  const reqSkills = requirements?.requiredSkills || [];
  const candidateSkillMap = new Map();
  for (const s of candidate.skills || []) {
    const norm = normalizeSkillName(s.name);
    if (norm) candidateSkillMap.set(norm, PROFICIENCY_RANK[s.level] || 2);
  }

  // 1. Required skill relevance (30%)
  let requiredSkillScore = 0.5;
  const relevantSkills = [];
  const missingSkills = [];
  if (reqSkills.length > 0) {
    let totalW = 0;
    let earnedW = 0;
    for (const req of reqSkills) {
      const norm = normalizeSkillName(req.name);
      const w = IMPORTANCE_WEIGHT[req.importance] || 2;
      const minRank = PROFICIENCY_RANK[req.minLevel] || 2;
      totalW += w;
      const cRank = candidateSkillMap.get(norm);
      if (cRank) {
        relevantSkills.push(req.name);
        earnedW += cRank >= minRank ? w : w * 0.6;
      } else {
        missingSkills.push(req.name);
      }
    }
    requiredSkillScore = totalW > 0 ? earnedW / totalW : 0.5;
  }

  // 2. Complementary skill contribution (20%) — marginal gain for missing team skills
  let complementaryScore = requiredSkillScore;
  const uniqueContribution = [];
  if (existingTeamCoverage?.missing?.length > 0) {
    let coveredGaps = 0;
    for (const m of existingTeamCoverage.missing) {
      const norm = normalizeSkillName(m.name);
      if (candidateSkillMap.has(norm)) {
        coveredGaps += m.importance === "critical" ? 1.5 : 1;
        uniqueContribution.push(m.name);
      }
    }
    const maxGaps = existingTeamCoverage.missing.reduce(
      (sum, m) => sum + (m.importance === "critical" ? 1.5 : 1),
      0
    );
    complementaryScore = maxGaps > 0 ? Math.min(1, coveredGaps / maxGaps) : 0;
  }

  // 3. Research interest alignment (15%)
  const researchTarget = [
    ...(requirements?.researchCapabilities || []),
    ...(requirements?.domainKnowledge || []),
    problem?.category || "",
  ];
  const researchOverlap = overlapRatio(
    [...(candidate.researchInterests || []), ...(candidate.interests || [])],
    researchTarget
  );
  const researchScore = researchOverlap !== null ? researchOverlap : 0.4;

  // 4. Previous project experience (15%)
  const projectCount = candidate.previousProjectCount || 0;
  const experienceScore = Math.min(1, projectCount / 3);

  // 5. Availability compatibility (10%)
  let availabilityScore = 0.6;
  const limitations = [];
  if (candidate.availabilityStatus === "available") availabilityScore = 1;
  else if (candidate.availabilityStatus === "limited") {
    availabilityScore = 0.5;
    limitations.push("Limited availability");
  } else if (candidate.availabilityStatus === "unavailable") {
    availabilityScore = 0.1;
    limitations.push("Currently marked unavailable");
  }

  // 6. Domain knowledge (10%)
  const domainOverlap = overlapRatio(
    [...(candidate.preferredDomains || []), candidate.department || ""],
    [...(requirements?.domainKnowledge || []), ...(requirements?.interdisciplinaryFields || []), problem?.category || ""]
  );
  const domainScore = domainOverlap !== null ? domainOverlap : 0.4;

  const factorScores = {
    requiredSkillRelevance: Math.round(requiredSkillScore * 100),
    complementaryContribution: Math.round(complementaryScore * 100),
    researchInterestAlignment: Math.round(researchScore * 100),
    previousProjectExperience: Math.round(experienceScore * 100),
    availabilityCompatibility: Math.round(availabilityScore * 100),
    domainKnowledge: Math.round(domainScore * 100),
  };

  const matchScore = Math.round(
    (requiredSkillScore * weights.requiredSkillRelevance +
      complementaryScore * weights.complementaryContribution +
      researchScore * weights.researchInterestAlignment +
      experienceScore * weights.previousProjectExperience +
      availabilityScore * weights.availabilityCompatibility +
      domainScore * weights.domainKnowledge) *
      100
  );

  const missingInfo = [];
  if (!candidate.skills || candidate.skills.length === 0) missingInfo.push("No skills listed");
  if (!candidate.researchInterests?.length) missingInfo.push("No research interests listed");
  const confidence =
    missingInfo.length === 0 ? "high" : missingInfo.length === 1 ? "moderate" : "low";

  const reasons = [];
  if (relevantSkills.length > 0) reasons.push(`Matches required skills: ${relevantSkills.slice(0, 4).join(", ")}`);
  if (uniqueContribution.length > 0) reasons.push(`Covers missing team gap(s): ${uniqueContribution.join(", ")}`);
  if (projectCount > 0) reasons.push(`Completed/participated in ${projectCount} prior project(s)`);
  if (availabilityScore === 1) reasons.push("Available for new team commitments");

  return {
    userId: String(candidate.userId),
    fullname: candidate.fullname,
    username: candidate.username,
    department: candidate.department || null,
    matchScore: Math.max(0, Math.min(100, matchScore)),
    algorithmVersion: TEAM_FORMATION_ALGORITHM_VERSION,
    factorScores,
    relevantSkills,
    missingSkills: missingSkills.slice(0, 6),
    uniqueContribution,
    availabilityStatus: candidate.availabilityStatus || "available",
    reasons,
    limitations,
    confidence,
    missingInformation: missingInfo,
    note: "Score represents compatibility with current requirements, not overall student ability.",
  };
}

/**
 * Load opted-in student capability records (privacy-respecting, no sensitive attributes).
 */
export async function loadEligibleStudentCapabilities({ excludeUserIds = [] } = {}) {
  const excludeSet = new Set(excludeUserIds.map(String));
  const users = await User.find({ role: "student", isActive: { $ne: false } })
    .select("_id fullname username")
    .lean();

  const filteredUsers = users.filter((u) => !excludeSet.has(String(u._id)));
  if (filteredUsers.length === 0) return [];

  const userIds = filteredUsers.map((u) => u._id);
  const [profiles, projectCounts] = await Promise.all([
    Profile.find({ user: { $in: userIds } })
      .select("user roleProfile student_profile")
      .lean(),
    Project.aggregate([
      { $match: { createdBy: { $in: userIds } } },
      { $group: { _id: "$createdBy", count: { $sum: 1 } } },
    ]),
  ]);

  const spIds = profiles
    .map((p) => p.roleProfile || p.student_profile)
    .filter(Boolean);
  const studentProfiles = spIds.length
    ? await StudentProfile.find({ _id: { $in: spIds } })
        .select("department currentSemester skills interests researchInterests preferredDomains availabilityStatus weeklyHoursAvailable openToTeamInvites")
        .lean()
    : [];

  const spMap = new Map(studentProfiles.map((sp) => [String(sp._id), sp]));
  const profileMap = new Map(profiles.map((p) => [String(p.user), p]));
  const countMap = new Map(projectCounts.map((c) => [String(c._id), c.count]));

  const capabilities = [];
  for (const u of filteredUsers) {
    const bp = profileMap.get(String(u._id));
    const sp = bp ? spMap.get(String(bp.roleProfile || bp.student_profile)) : null;
    if (sp && sp.openToTeamInvites === false) continue; // Respect student opt-in preference
    capabilities.push({
      userId: u._id,
      fullname: u.fullname,
      username: u.username,
      department: sp?.department || null,
      skills: Array.isArray(sp?.skills) ? sp.skills : [],
      interests: Array.isArray(sp?.interests) ? sp.interests : [],
      researchInterests: Array.isArray(sp?.researchInterests) ? sp.researchInterests : [],
      preferredDomains: Array.isArray(sp?.preferredDomains) ? sp.preferredDomains : [],
      availabilityStatus: sp?.availabilityStatus || "available",
      weeklyHoursAvailable: sp?.weeklyHoursAvailable ?? null,
      previousProjectCount: countMap.get(String(u._id)) || 0,
    });
  }
  return capabilities;
}

export async function getMemberCapabilitiesForUsers(userIds = []) {
  if (!Array.isArray(userIds) || userIds.length === 0) return [];
  const profiles = await Profile.find({ user: { $in: userIds } })
    .select("user roleProfile student_profile")
    .lean();
  const spIds = profiles.map((p) => p.roleProfile || p.student_profile).filter(Boolean);
  const studentProfiles = spIds.length
    ? await StudentProfile.find({ _id: { $in: spIds } })
        .select("department skills interests researchInterests preferredDomains availabilityStatus weeklyHoursAvailable")
        .lean()
    : [];
  const spMap = new Map(studentProfiles.map((sp) => [String(sp._id), sp]));
  const profileMap = new Map(profiles.map((p) => [String(p.user), p]));

  return userIds.map((uid) => {
    const bp = profileMap.get(String(uid));
    const sp = bp ? spMap.get(String(bp.roleProfile || bp.student_profile)) : null;
    return {
      userId: String(uid),
      skills: Array.isArray(sp?.skills) ? sp.skills : [],
      availabilityStatus: sp?.availabilityStatus || "available",
      weeklyHoursAvailable: sp?.weeklyHoursAvailable ?? null,
    };
  });
}

/**
 * Deterministic multi-dimensional project feasibility assessment.
 * Integrates Stage 5 historical failure memory when available.
 */
export async function computeFeasibilityAssessment({
  project,
  requirements,
  memberCapabilities = [],
  financialInputs = null,
  resourceAvailabilityConfirmed = false,
  mentorAssigned = false,
}) {
  const skillCoverage = computeTeamSkillCoverage(
    requirements?.requiredSkills || [],
    memberCapabilities
  );

  // Pull Stage 5 historical failure memory for risk awareness
  const historicalAttempts = project?.problem
    ? await SolutionAttempt.find({
        problem: project.problem,
        outcomeStatus: "failed",
        isDeleted: false,
      })
        .select("_id attemptTitle failureReasons lessonsLearned evidenceQuality")
        .limit(5)
        .lean()
    : [];

  const criticalBlockers = [];
  const assumptions = [];
  const missingInformation = [];
  const recommendedImprovements = [...(skillCoverage.recommendations || [])];

  // 1. Technical feasibility (30%)
  const techScore = skillCoverage.available ? skillCoverage.weightedCoveragePercent : null;
  if (skillCoverage.criticalMissing?.length > 0) {
    criticalBlockers.push(
      `Missing critical skill(s): ${skillCoverage.criticalMissing.join(", ")}`
    );
  }
  if (!skillCoverage.available) {
    missingInformation.push("Structured problem skill requirements not defined yet");
  }

  // 2. Resource feasibility (20%)
  let resourceScore = null;
  const hasResourceReqs =
    (requirements?.requiredEquipment?.length || 0) > 0 ||
    (requirements?.requiredDatasets?.length || 0) > 0;
  if (resourceAvailabilityConfirmed) {
    resourceScore = 100;
  } else if (hasResourceReqs) {
    resourceScore = 50;
    if ((requirements?.requiredEquipment?.length || 0) > 0) {
      assumptions.push("Required equipment availability has not been confirmed.");
      recommendedImprovements.push("Confirm access to required equipment or identify alternatives.");
    }
    if ((requirements?.requiredDatasets?.length || 0) > 0) {
      criticalBlockers.push("Required dataset availability is not yet confirmed.");
    }
  } else {
    missingInformation.push("Resource/equipment availability confirmation");
  }

  // 3. Time feasibility (20%)
  const availCount = memberCapabilities.filter((m) => m.availabilityStatus !== "unavailable").length;
  const timeScore =
    memberCapabilities.length === 0
      ? null
      : Math.round((availCount / memberCapabilities.length) * 100);
  if (memberCapabilities.length === 0) missingInformation.push("Team member availability data");

  // 4. Research feasibility (15%)
  const researchScore = historicalAttempts.length > 0 ? 75 : null;
  if (researchScore === null) {
    missingInformation.push("Prior research / experimental attempt records (Stage 5)");
  }

  // 5. Operational feasibility (10%)
  const operationalScore = mentorAssigned ? 85 : 55;
  if (!mentorAssigned) {
    recommendedImprovements.push("Request a faculty mentor to strengthen operational feasibility.");
  }

  // 6. Financial feasibility (5%)
  let financialScore = null;
  if (
    financialInputs &&
    financialInputs.estimatedCost !== "" &&
    financialInputs.estimatedCost !== undefined &&
    financialInputs.estimatedCost !== null &&
    financialInputs.availableBudget !== "" &&
    financialInputs.availableBudget !== undefined &&
    financialInputs.availableBudget !== null &&
    Number.isFinite(Number(financialInputs.estimatedCost)) &&
    Number.isFinite(Number(financialInputs.availableBudget))
  ) {
    const cost = Number(financialInputs.estimatedCost);
    const budget = Number(financialInputs.availableBudget);
    financialScore = cost <= 0 ? 100 : Math.min(100, Math.round((budget / cost) * 100));
    if (budget < cost) {
      recommendedImprovements.push("Estimated cost exceeds reported available budget.");
    }
  } else {
    missingInformation.push("User-provided cost and budget estimates");
  }

  const dimensionScores = {
    technical: techScore,
    resource: resourceScore,
    time: timeScore,
    research: researchScore,
    operational: operationalScore,
    financial: financialScore,
  };

  // Compute overallScore ONLY when core required inputs are present (no fabricated baseline scores)
  const hasAnyMissing = Object.values(dimensionScores).some((v) => v === null);
  const overallScore = hasAnyMissing
    ? null
    : Math.max(
        0,
        Math.min(
          100,
          Math.round(
            dimensionScores.technical * FEASIBILITY_WEIGHTS.technical +
              dimensionScores.resource * FEASIBILITY_WEIGHTS.resource +
              dimensionScores.time * FEASIBILITY_WEIGHTS.time +
              dimensionScores.research * FEASIBILITY_WEIGHTS.research +
              dimensionScores.operational * FEASIBILITY_WEIGHTS.operational +
              dimensionScores.financial * FEASIBILITY_WEIGHTS.financial
          )
        )
      );

  const confidenceLevel =
    missingInformation.length === 0
      ? "high"
      : missingInformation.length <= 2
        ? "moderate"
        : "low";

  return {
    algorithmVersion: FEASIBILITY_ALGORITHM_VERSION,
    overallScore,
    interpretation: interpretFeasibilityScore(overallScore),
    dimensionScores,
    weightsUsed: FEASIBILITY_WEIGHTS,
    criticalBlockers,
    assumptions,
    missingInformation,
    confidenceLevel,
    recommendedImprovements: [...new Set(recommendedImprovements)],
    skillCoverageSnapshot: skillCoverage,
    historicalRiskReferences: historicalAttempts.map((a) => ({
      attemptId: String(a._id),
      title: a.attemptTitle,
      evidenceQuality: a.evidenceQuality,
      lessons: (a.lessonsLearned || []).slice(0, 2),
      note: "Previous failure highlights a potential risk, not a guaranteed outcome.",
    })),
  };
}
