import crypto from "crypto";
import mongoose from "mongoose";
import {
  DEPARTMENT_DOMAIN_MAP,
  RECOMMENDATION_LIMITS,
  RECOMMENDATION_VERSION,
  resolveExperimentWeights,
} from "../config/recommendation.config.js";
import { AICache } from "../models/ai-cache.models.js";
import { Problem } from "../models/problem.models.js";
import { ProblemEmbedding } from "../models/problem-embedding.models.js";
import { ProblemInteraction } from "../models/problem-interaction.models.js";
import { Profile } from "../models/profile.models.js";
import { Project } from "../models/project.models.js";
import {
  RecommendationFeedback,
  RECOMMENDATION_FEEDBACK_TYPES,
} from "../models/recommendation-feedback.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";
import { SavedProblem } from "../models/saved-problem.models.js";
import { StudentProfile } from "../models/student-profile.models.js";
import { Team } from "../models/team-models.js";
import {
  cosineSimilarity,
  generateGeminiEmbedding,
  getGeminiConfig,
  recordAICacheHit,
} from "./gemini.service.js";
import { computeSkillCompatibility } from "./skill-compatibility.service.js";

const EMBEDDING_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

const recommendationCache = new Map();
const refreshCooldownMap = new Map();

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

function cleanStringArray(arr, maxItems = 12) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || "").trim()).filter(Boolean))].slice(0, maxItems);
}

function normalizeText(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(text) {
  return normalizeText(text)
    .split(/[^a-z0-9+#]+/)
    .filter((t) => t.length >= 2);
}

function formatShortDescription(descriptionArr, maxLen = 220) {
  const joined = Array.isArray(descriptionArr)
    ? descriptionArr.map((d) => String(d || "").trim()).filter(Boolean).join(" ")
    : String(descriptionArr || "").trim();
  if (joined.length <= maxLen) return joined;
  return `${joined.slice(0, maxLen - 3).trim()}...`;
}

function jaccardSimilarity(tokensA, tokensB) {
  if (!tokensA.length || !tokensB.length) return 0;
  const setA = new Set(tokensA);
  const setB = new Set(tokensB);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter++;
  }
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

export function invalidateRecommendationCache(userId) {
  if (userId) {
    const prefix = `${String(userId)}:`;
    for (const key of recommendationCache.keys()) {
      if (key.startsWith(prefix)) {
        recommendationCache.delete(key);
      }
    }
    if (mongoose.connection.readyState === 1) {
      AICache.deleteMany({
        feature: "problem_recommendation",
        cacheKey: { $regex: `^rec:${String(userId)}:` },
      }).catch(() => {});
    }
  } else {
    recommendationCache.clear();
    if (mongoose.connection.readyState === 1) {
      AICache.deleteMany({ feature: "problem_recommendation" }).catch(() => {});
    }
  }
}

export async function recordProblemInteraction(userId, problemId, interactionType) {
  if (!userId || !problemId || mongoose.connection.readyState !== 1) return null;
  try {
    const problem = await Problem.findOne({ _id: problemId, isDeleted: false })
      .select("category")
      .lean();
    if (!problem) return null;

    return await ProblemInteraction.findOneAndUpdate(
      { user: userId, problem: problemId, interactionType },
      {
        $inc: { count: 1 },
        $set: {
          problemCategory: problem.category,
          lastInteractedAt: new Date(),
        },
      },
      { upsert: true, new: true }
    ).lean();
  } catch {
    return null;
  }
}

export async function recordRecommendationFeedback(userId, problemId, feedback) {
  if (feedback === "clear") {
    await RecommendationFeedback.deleteOne({ user: userId, problem: problemId });
    invalidateRecommendationCache(userId);
    return { feedback: null, cleared: true };
  }

  if (!RECOMMENDATION_FEEDBACK_TYPES.includes(feedback)) {
    throw new Error("Invalid feedback type");
  }

  const problem = await Problem.findOne({ _id: problemId, isDeleted: false })
    .select("_id category")
    .lean();
  if (!problem) {
    return null;
  }

  const doc = await RecommendationFeedback.findOneAndUpdate(
    { user: userId, problem: problemId },
    {
      $set: {
        feedback,
        problemCategory: problem.category,
      },
    },
    { upsert: true, new: true }
  ).lean();

  invalidateRecommendationCache(userId);
  return doc;
}

async function getOrCreateCachedTextEmbedding({ feature, cacheKey, text, userId }) {
  const clean = String(text || "").trim();
  if (clean.length < 3) return null;

  if (mongoose.connection.readyState === 1) {
    try {
      const cached = await AICache.findOne({
        cacheKey,
        expiresAt: { $gt: new Date() },
      }).lean();
      if (cached?.payload?.embedding?.length) {
        return cached.payload.embedding;
      }
    } catch {
      // ignore cache read error
    }
  }

  const res = await generateGeminiEmbedding({
    feature,
    userId,
    dedupeKey: cacheKey,
    text: clean,
    taskType: "SEMANTIC_SIMILARITY",
  });
  if (!res.ok || !Array.isArray(res.embedding)) return null;

  if (mongoose.connection.readyState === 1) {
    AICache.findOneAndUpdate(
      { cacheKey },
      {
        $set: {
          cacheKey,
          feature,
          model: res.model,
          payload: { embedding: res.embedding },
          expiresAt: new Date(Date.now() + EMBEDDING_CACHE_TTL_MS),
        },
      },
      { upsert: true }
    ).catch(() => {});
  }

  return res.embedding;
}

/**
 * Gather academic, skill, interest, project history, and interaction signals
 * without including personal/contact PII.
 */
export async function buildStudentRecommendationContext(
  userId,
  { withEmbeddings = false } = {}
) {
  const [profile, teams, adoptedProblems, feedbackDocs, savedDocs, interactionDocs] =
    await Promise.all([
      Profile.findOne({ user: userId })
        .select("bio roleProfile roleProfileModel student_profile")
        .lean(),
      Team.find({ $or: [{ leader: userId }, { teamMembers: userId }] })
        .select("_id")
        .lean(),
      Problem.find({
        isDeleted: false,
        $or: [{ adoptedBy: userId }, { "adoptions.user": userId }],
      })
        .select("_id title category subCategory problemType skills")
        .lean(),
      RecommendationFeedback.find({ user: userId })
        .select("problem feedback problemCategory updatedAt")
        .lean(),
      SavedProblem.find({ user: userId })
        .populate("problem", "category")
        .select("problem")
        .lean(),
      ProblemInteraction.find({ user: userId })
        .select("problem interactionType problemCategory count")
        .sort({ lastInteractedAt: -1 })
        .limit(50)
        .lean(),
    ]);

  let studentProfile = null;
  const studentProfileId =
    profile?.roleProfileModel === ROLE_PROFILE_MODEL.student
      ? profile.roleProfile
      : profile?.student_profile;

  if (studentProfileId) {
    studentProfile = await StudentProfile.findById(studentProfileId)
      .select(
        "department degree currentYear currentSemester skills interests researchInterests preferredDomains"
      )
      .lean();
  }

  const teamIds = teams.map((t) => t._id);
  const projectQuery =
    teamIds.length > 0
      ? { $or: [{ createdBy: userId }, { team: { $in: teamIds } }] }
      : { createdBy: userId };

  const projects = await Project.find(projectQuery)
    .select("projectName projectDescription objective technologies status problem updatedAt")
    .populate("problem", "_id category subCategory problemType skills")
    .sort({ updatedAt: -1 })
    .limit(10)
    .lean();

  const excludedProblemIds = new Set(adoptedProblems.map((p) => String(p._id)));
  for (const proj of projects) {
    if (proj.problem?._id) {
      excludedProblemIds.add(String(proj.problem._id));
    }
  }

  const feedbackByProblem = new Map();
  const categoryBias = new Map();

  for (const fb of feedbackDocs) {
    feedbackByProblem.set(String(fb.problem), fb.feedback);
    if (fb.problemCategory) {
      const delta = fb.feedback === "interested" ? 0.15 : -0.15;
      categoryBias.set(
        fb.problemCategory,
        (categoryBias.get(fb.problemCategory) || 0) + delta
      );
    }
  }

  for (const sv of savedDocs) {
    const cat = sv.problem?.category;
    if (cat) {
      categoryBias.set(cat, (categoryBias.get(cat) || 0) + 0.08);
    }
  }

  for (const inter of interactionDocs) {
    if (!inter.problemCategory) continue;
    const weight =
      inter.interactionType === "proposal_submitted"
        ? 0.14
        : inter.interactionType === "adopt"
          ? 0.12
          : inter.interactionType === "bookmark"
            ? 0.08
            : Math.min(0.05, Math.log1p(inter.count || 1) * 0.02);
    categoryBias.set(
      inter.problemCategory,
      (categoryBias.get(inter.problemCategory) || 0) + weight
    );
  }

  // Clamp category bias to prevent single-domain domination or suppression
  for (const [cat, val] of categoryBias.entries()) {
    categoryBias.set(
      cat,
      Math.max(
        -RECOMMENDATION_LIMITS.maxInteractionPenalty,
        Math.min(RECOMMENDATION_LIMITS.maxInteractionBoost, val)
      )
    );
  }

  const skills = Array.isArray(studentProfile?.skills)
    ? studentProfile.skills
        .filter((s) => s?.name && String(s.name).trim())
        .map((s) => ({
          name: String(s.name).trim(),
          level: s.level || "intermediate",
        }))
    : [];

  const interests = cleanStringArray(studentProfile?.interests);
  const researchInterests = cleanStringArray(studentProfile?.researchInterests);
  const preferredDomains = cleanStringArray(studentProfile?.preferredDomains);

  const previousProjects = projects
    .slice(0, RECOMMENDATION_LIMITS.maxProjectsPerStudent)
    .map((p) => ({
      projectId: String(p._id),
      projectName: p.projectName,
      projectDescription: p.projectDescription
        ? String(p.projectDescription).trim().slice(0, 200)
        : "",
      objective: p.objective ? String(p.objective).trim().slice(0, 180) : "",
      technologies: cleanStringArray(p.technologies, 10),
      status: p.status,
      problemCategory: p.problem?.category || null,
      problemType: p.problem?.problemType || null,
    }));

  const previouslyAdoptedTopics = adoptedProblems.map((p) => ({
    category: p.category,
    subCategory: cleanStringArray(p.subCategory, 5),
    problemType: p.problemType,
    skills: cleanStringArray(p.skills, 8),
  }));

  const academicProfile = {
    department: studentProfile?.department || null,
    degree: studentProfile?.degree || null,
    currentYear: studentProfile?.currentYear || null,
    currentSemester: studentProfile?.currentSemester || null,
    skills,
    interests,
    researchInterests,
    preferredDomains,
    bio: profile?.bio ? String(profile.bio).trim().slice(0, 400) : null,
    previousProjects,
    previouslyAdoptedTopics,
  };

  const hasUsefulSignals = Boolean(
    academicProfile.department ||
      academicProfile.degree ||
      skills.length > 0 ||
      interests.length > 0 ||
      researchInterests.length > 0 ||
      preferredDomains.length > 0 ||
      academicProfile.bio ||
      previousProjects.length > 0
  );

  let recommendationType = "general";
  if (
    academicProfile.department &&
    skills.length > 0 &&
    (researchInterests.length > 0 || interests.length > 0 || previousProjects.length > 0)
  ) {
    recommendationType = "personalized";
  } else if (hasUsefulSignals) {
    recommendationType = "profile_based";
  }

  let interestEmbedding = null;
  const projectEmbeddings = new Map();

  if (withEmbeddings) {
    const embConfig = getGeminiConfig("query_embedding");
    const allInterests = [...researchInterests, ...interests, ...preferredDomains];
    if (allInterests.length > 0) {
      const interestText = `Research interests: ${allInterests.join(", ")}`;
      const iHash = hashValue({
        text: normalizeText(interestText),
        model: embConfig.model,
        dim: embConfig.embeddingDimensions,
      });
      interestEmbedding = await getOrCreateCachedTextEmbedding({
        feature: "query_embedding",
        cacheKey: `stu_int:${String(userId)}:${iHash}`,
        text: interestText,
        userId,
      });
    }

    for (const proj of previousProjects) {
      const projText = [
        proj.projectName,
        proj.projectDescription,
        proj.objective,
        proj.technologies.join(", "),
        proj.problemCategory,
      ]
        .filter(Boolean)
        .join(" | ");
      if (!projText) continue;
      const pHash = hashValue({
        text: normalizeText(projText),
        model: embConfig.model,
        dim: embConfig.embeddingDimensions,
      });
      const vec = await getOrCreateCachedTextEmbedding({
        feature: "query_embedding",
        cacheKey: `stu_proj:${proj.projectId}:${pHash}`,
        text: projText,
        userId,
      });
      if (vec) projectEmbeddings.set(proj.projectId, vec);
    }
  }

  const profileSummary = {
    department: academicProfile.department,
    degree: academicProfile.degree,
    currentYear: academicProfile.currentYear,
    skillCount: skills.length,
    interestCount: interests.length + researchInterests.length + preferredDomains.length,
    projectCount: previousProjects.length,
    hasProfile: Boolean(studentProfile),
    hasUsefulSignals,
    recommendationType,
  };

  const feedbackSignature = feedbackDocs
    .map((f) => `${f.problem}:${f.feedback}`)
    .sort()
    .join("|");

  const interactionSignature = Array.from(categoryBias.entries())
    .map(([k, v]) => `${k}:${v.toFixed(2)}`)
    .sort()
    .join("|");

  return {
    academicProfile,
    profileSummary,
    recommendationType,
    excludedProblemIds,
    feedbackByProblem,
    categoryBias,
    interestEmbedding,
    projectEmbeddings,
    profileSignature: hashValue({
      academicProfile,
      feedbackSignature,
      interactionSignature,
    }),
  };
}

function computeInterestScore(academicProfile, interestEmbedding, problem, problemVec) {
  const allInterests = [
    ...academicProfile.researchInterests,
    ...academicProfile.interests,
    ...academicProfile.preferredDomains,
  ];
  if (allInterests.length === 0) {
    return { available: false, score: null, matchedInterests: [] };
  }

  const probText = normalizeText(
    `${problem.title} ${(problem.description || []).join(" ")} ${problem.category} ${(problem.skills || []).join(" ")} ${(problem.tags || []).join(" ")}`
  );
  const probTokens = new Set(tokenize(probText));

  const matchedInterests = [];
  let lexicalHits = 0;
  for (const intr of allInterests) {
    const norm = normalizeText(intr);
    const toks = tokenize(norm);
    if (probText.includes(norm) || toks.some((t) => probTokens.has(t))) {
      matchedInterests.push(intr);
      lexicalHits++;
    }
  }

  const lexicalScore = Math.min(1, lexicalHits / Math.max(1, Math.min(allInterests.length, 3)));

  if (interestEmbedding && problemVec) {
    const rawCos = Math.max(0, cosineSimilarity(interestEmbedding, problemVec));
    // Calibrate cosine similarity + lexical signal
    const combined = Math.min(1, rawCos * 0.75 + lexicalScore * 0.25);
    return {
      available: true,
      score: Number(combined.toFixed(4)),
      matchedInterests: matchedInterests.slice(0, 4),
    };
  }

  return {
    available: true,
    score: Number(lexicalScore.toFixed(4)),
    matchedInterests: matchedInterests.slice(0, 4),
  };
}

function computeProjectScore(academicProfile, projectEmbeddings, problem, problemVec) {
  const projects = academicProfile.previousProjects || [];
  if (projects.length === 0) {
    return { available: false, score: null, relevantProject: null };
  }

  const probTokens = tokenize(
    `${problem.title} ${(problem.description || []).join(" ")} ${problem.category} ${(problem.skills || []).join(" ")} ${(problem.technologies || []).join(" ")}`
  );

  let bestScore = -1;
  let bestProject = null;

  for (const proj of projects) {
    const projTokens = tokenize(
      `${proj.projectName} ${proj.projectDescription} ${proj.objective} ${proj.technologies.join(" ")} ${proj.problemCategory || ""}`
    );
    const lex = jaccardSimilarity(projTokens, probTokens);
    const techOverlap = jaccardSimilarity(
      proj.technologies.map(normalizeText),
      [...(problem.skills || []), ...(problem.technologies || [])].map(normalizeText)
    );
    const catBonus = proj.problemCategory && proj.problemCategory === problem.category ? 0.25 : 0;

    const pVec = projectEmbeddings?.get(proj.projectId);
    const sem = pVec && problemVec ? Math.max(0, cosineSimilarity(pVec, problemVec)) : 0;

    const score = pVec && problemVec
      ? Math.min(1, sem * 0.6 + techOverlap * 0.2 + lex * 0.1 + catBonus * 0.1)
      : Math.min(1, techOverlap * 0.45 + lex * 0.35 + catBonus);

    if (score > bestScore) {
      bestScore = score;
      bestProject = proj;
    }
  }

  return {
    available: true,
    score: Number(Math.max(0, Math.min(1, bestScore)).toFixed(4)),
    relevantProject: bestScore > 0.08 && bestProject ? bestProject.projectName : null,
  };
}

function computeDepartmentScore(academicProfile, problem) {
  const dept = normalizeText(academicProfile.department);
  if (!dept) {
    return { available: false, score: null };
  }

  const problemDepts = (problem.departments || []).map(normalizeText);
  if (problemDepts.some((d) => d.includes(dept) || dept.includes(d))) {
    return { available: true, score: 1 };
  }

  let domainEntry = null;
  for (const [key, val] of Object.entries(DEPARTMENT_DOMAIN_MAP)) {
    if (dept.includes(key) || key.includes(dept)) {
      domainEntry = val;
      break;
    }
  }

  if (!domainEntry) {
    return { available: true, score: 0.35 };
  }

  const catMatch = domainEntry.categories.includes(problem.category) ? 0.7 : 0;
  const probText = normalizeText(
    `${problem.title} ${(problem.description || []).join(" ")} ${(problem.skills || []).join(" ")}`
  );
  const kwHits = domainEntry.keywords.filter((kw) => probText.includes(kw)).length;
  const kwScore = Math.min(0.6, kwHits * 0.2);

  return {
    available: true,
    score: Number(Math.min(1, Math.max(catMatch, kwScore)).toFixed(4)),
  };
}

function computeDifficultyCompatibility(academicProfile, problem) {
  const sev = problem.severity;
  if (!sev) {
    return { available: false, score: null, label: "Insufficient information" };
  }

  const year = Number(academicProfile.currentYear) || 0;
  const skillCount = (academicProfile.skills || []).length;
  const projCount = (academicProfile.previousProjects || []).length;

  if (!year && skillCount === 0 && projCount === 0) {
    return { available: false, score: null, label: "Insufficient information" };
  }

  const studentExpLevel = Math.min(
    4,
    (year >= 3 ? 2 : year >= 1 ? 1 : 1) + (skillCount >= 5 ? 1 : 0) + (projCount >= 2 ? 1 : 0)
  );
  const problemDifficulty =
    sev === "critical" ? 4 : sev === "high" ? 3 : sev === "moderate" ? 2 : 1;

  const diff = problemDifficulty - studentExpLevel;
  if (diff <= 0) {
    return { available: true, score: 0.95, label: "Suitable for current experience" };
  }
  if (diff === 1) {
    return { available: true, score: 0.75, label: "Moderate learning opportunity" };
  }
  return { available: true, score: 0.55, label: "Challenging" };
}

function computeInteractionScore(context, problem) {
  const pid = String(problem._id);
  const fb = context.feedbackByProblem.get(pid);
  const catBias = context.categoryBias.get(problem.category) || 0;

  if (!fb && catBias === 0) {
    return { available: false, score: null };
  }

  let base = 0.5 + catBias;
  if (fb === "interested") base += 0.35;
  else if (fb === "not_interested" || fb === "not_relevant") base -= 0.45;

  return {
    available: true,
    score: Number(Math.max(0, Math.min(1, base)).toFixed(4)),
  };
}

function buildStructuredExplanations({
  skillRes,
  interestRes,
  projectRes,
  deptRes,
  diffRes,
  factorContributions,
  academicProfile,
  problem,
}) {
  const explanations = [];

  if (skillRes.available && skillRes.matchedSkills.length > 0) {
    const totalReq =
      skillRes.matchedSkills.length +
      skillRes.relatedMatchedSkills.length +
      skillRes.missingRequiredSkills.length;
    explanations.push({
      factor: "skills",
      text: `Matches ${skillRes.matchedSkills.length} of ${totalReq} technical skills (${skillRes.matchedSkills.slice(0, 4).join(", ")}).`,
      evidence: skillRes.matchedSkills,
      contribution: factorContributions.skills ?? 0,
    });
  }

  if (interestRes.available && interestRes.score >= 0.4) {
    const intrText =
      interestRes.matchedInterests.length > 0
        ? `Closely aligned with your interest in ${interestRes.matchedInterests.slice(0, 3).join(", ")}.`
        : "Semantically aligned with your research interests.";
    explanations.push({
      factor: "interests",
      text: intrText,
      evidence: interestRes.matchedInterests,
      contribution: factorContributions.interests ?? 0,
    });
  }

  if (projectRes.available && projectRes.relevantProject) {
    explanations.push({
      factor: "previousProjects",
      text: `Similar to your previous "${projectRes.relevantProject}" project.`,
      evidence: [projectRes.relevantProject],
      contribution: factorContributions.previousProjects ?? 0,
    });
  }

  if (deptRes.available && deptRes.score >= 0.65 && academicProfile.department) {
    explanations.push({
      factor: "department",
      text: `Relevant to your ${academicProfile.department} background (${String(problem.category || "").replace(/_/g, " ")}).`,
      evidence: [academicProfile.department],
      contribution: factorContributions.department ?? 0,
    });
  }

  if (skillRes.missingRequiredSkills.length > 0) {
    explanations.push({
      factor: "skillGap",
      text: `Requires ${skillRes.missingRequiredSkills.length} additional skill(s) you can develop (${skillRes.missingRequiredSkills.slice(0, 3).join(", ")}).`,
      evidence: skillRes.missingRequiredSkills.slice(0, 3),
      contribution: 0,
    });
  }

  if (explanations.length === 0) {
    explanations.push({
      factor: "general",
      text: `Verified ${String(problem.category || "community").replace(/_/g, " ")} problem (${diffRes.label}).`,
      evidence: [problem.category],
      contribution: 0,
    });
  }

  return explanations;
}

export function evaluateSingleProblemForStudent(
  context,
  problem,
  problemVec = null,
  weights = resolveExperimentWeights("default")
) {
  const skillRes = computeSkillCompatibility({
    studentSkills: context.academicProfile.skills,
    requiredSkills: problem.skills || [],
    optionalSkills: problem.technologies || [],
  });
  const interestRes = computeInterestScore(
    context.academicProfile,
    context.interestEmbedding,
    problem,
    problemVec
  );
  const projectRes = computeProjectScore(
    context.academicProfile,
    context.projectEmbeddings,
    problem,
    problemVec
  );
  const deptRes = computeDepartmentScore(context.academicProfile, problem);
  const diffRes = computeDifficultyCompatibility(context.academicProfile, problem);
  const interRes = computeInteractionScore(context, problem);

  const rawFactors = {
    skills: skillRes.available ? skillRes.score : null,
    interests: interestRes.available ? interestRes.score : null,
    previousProjects: projectRes.available ? projectRes.score : null,
    department: deptRes.available ? deptRes.score : null,
    difficulty: diffRes.available ? diffRes.score : null,
    interaction: interRes.available ? interRes.score : null,
  };

  let activeWeightSum = 0;
  let weightedSum = 0;
  for (const [key, val] of Object.entries(rawFactors)) {
    const w = Number(weights[key]) || 0;
    if (val !== null && Number.isFinite(val) && w > 0) {
      activeWeightSum += w;
      weightedSum += val * w;
    }
  }

  const normalizedScore01 =
    activeWeightSum > 0 ? Math.max(0, Math.min(1, weightedSum / activeWeightSum)) : 0;
  const matchScore = Math.max(0, Math.min(100, Math.round(normalizedScore01 * 100)));

  const factorScores = {};
  const factorContributions = {};
  for (const [key, val] of Object.entries(rawFactors)) {
    if (val === null) {
      factorScores[key] = null;
      factorContributions[key] = null;
    } else {
      factorScores[key] = Math.round(val * 100);
      const w = Number(weights[key]) || 0;
      factorContributions[key] =
        activeWeightSum > 0 ? Math.round(((val * w) / activeWeightSum) * 100) : 0;
    }
  }

  const explanations = buildStructuredExplanations({
    skillRes,
    interestRes,
    projectRes,
    deptRes,
    diffRes,
    factorContributions,
    academicProfile: context.academicProfile,
    problem,
  });

  let matchType = "technical_fit";
  if (
    factorContributions.interests &&
    factorContributions.interests >= (factorContributions.skills || 0)
  ) {
    matchType = "research_alignment";
  } else if (
    deptRes.available &&
    deptRes.score < 0.5 &&
    (skillRes.score || 0) >= 0.4
  ) {
    matchType = "interdisciplinary";
  } else if (skillRes.missingRequiredSkills.length > 0 && matchScore >= 45) {
    matchType = "skill_growth";
  }

  const fb = context.feedbackByProblem.get(String(problem._id)) || null;

  return {
    problemId: String(problem._id),
    title: problem.title,
    shortDescription: formatShortDescription(problem.description, 220),
    category: problem.category,
    subCategory: problem.subCategory || [],
    departments: problem.departments || [],
    problemType: problem.problemType,
    severity: problem.severity,
    urgency: problem.urgency,
    locationType: problem.locationType,
    approxNoPeopleAffected: problem.approxNoPeopleAffected || 0,
    problemPhoto: problem.problemPhoto,
    matchScore,
    relevanceScore: matchScore,
    factorScores,
    factorContributions,
    matchedSkills: skillRes.matchedSkills,
    matchingSkills: [...skillRes.matchedSkills, ...skillRes.relatedMatchedSkills],
    missingSkills: skillRes.missingRequiredSkills,
    missingRequiredSkills: skillRes.missingRequiredSkills,
    missingOptionalSkills: skillRes.missingOptionalSkills,
    suggestedSkills: skillRes.missingRequiredSkills.slice(0, 6),
    skillCoveragePercent: skillRes.skillCoveragePercent,
    learningPriorities: skillRes.learningPriorities,
    relevantProject: projectRes.relevantProject,
    matchedInterests: interestRes.matchedInterests,
    experienceCompatibility: diffRes.label,
    matchType,
    explanations,
    explanation: explanations.map((e) => e.text).join(" "),
    userFeedback: fb,
    recommendationVersion: RECOMMENDATION_VERSION,
    isFallback: false,
    _createdAtMs: problem.createdAt ? new Date(problem.createdAt).getTime() : 0,
    _vec: problemVec,
  };
}

/**
 * Legacy helper retained for backward compatibility.
 */
export function scoreAndDiversifyCandidates(
  context,
  eligibleProblems,
  maxCandidates = 20
) {
  const scored = eligibleProblems
    .map((p) => {
      const ev = evaluateSingleProblemForStudent(context, p, null);
      return {
        problem: p,
        score: ev.matchScore,
        matchedLabels: ev.matchingSkills.slice(0, 5),
        userFeedback: ev.userFeedback,
      };
    })
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, maxCandidates);
}

function applyDiversityAndTieBreak(items, limit) {
  const sorted = [...items].sort(
    (a, b) =>
      b.matchScore - a.matchScore ||
      (b.skillCoveragePercent ?? -1) - (a.skillCoveragePercent ?? -1) ||
      b._createdAtMs - a._createdAtMs ||
      a.problemId.localeCompare(b.problemId)
  );

  if (sorted.length <= limit) return sorted;

  const selected = [];
  const deferred = [];
  const catCounts = new Map();
  const maxPerCat = RECOMMENDATION_LIMITS.maxPerCategoryInTopK;

  for (const item of sorted) {
    if (selected.length >= limit) break;
    const cat = item.category || "other";
    const c = catCounts.get(cat) || 0;
    const tooSimilarToSelected =
      item._vec &&
      selected.some(
        (s) =>
          s._vec &&
          cosineSimilarity(item._vec, s._vec) >=
            RECOMMENDATION_LIMITS.nearDuplicateSemanticThreshold
      );

    if (c < maxPerCat && !tooSimilarToSelected) {
      selected.push(item);
      catCounts.set(cat, c + 1);
    } else {
      deferred.push(item);
    }
  }

  for (const item of deferred) {
    if (selected.length >= limit) break;
    selected.push(item);
  }

  return selected;
}

export async function getRecommendationsForStudent(
  userId,
  {
    limit = 6,
    page = 1,
    category = "",
    difficulty = "",
    sortBy = "matchScore",
    forceRefresh = false,
    experiment = "default",
    includeGeneral = false,
  } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 6, 1), 15);
  const safePage = Math.max(Number(page) || 1, 1);
  const context = await buildStudentRecommendationContext(userId, {
    withEmbeddings: true,
  });

  const eligibleFilter = {
    verificationStatus: "verified",
    isDeleted: false,
    isRejected: { $ne: true },
    isAdopted: { $ne: true },
    adoptedBy: { $ne: userId },
    "adoptions.user": { $ne: userId },
    ...(category ? { category: String(category).trim().toLowerCase() } : {}),
    ...(difficulty ? { severity: String(difficulty).trim().toLowerCase() } : {}),
    ...(context.excludedProblemIds.size > 0
      ? { _id: { $nin: [...context.excludedProblemIds] } }
      : {}),
  };

  const eligibleProblems = await Problem.find(eligibleFilter)
    .select(
      "title description category subCategory departments tags technologies problemType severity urgency locationType approxNoPeopleAffected problemPhoto skills impact createdAt updatedAt"
    )
    .sort({ createdAt: -1 })
    .limit(RECOMMENDATION_LIMITS.candidatePoolLimit)
    .lean();

  if (eligibleProblems.length === 0) {
    return {
      recommendationType: context.recommendationType,
      recommendations: [],
      pagination: { total: 0, page: safePage, limit: safeLimit, totalPages: 0 },
      meta: {
        limit: safeLimit,
        totalEligibleProblems: 0,
        candidatesEvaluated: 0,
        cached: false,
        isFallback: false,
        aiStatus: "no_eligible_problems",
        recommendationType: context.recommendationType,
        recommendationVersion: RECOMMENDATION_VERSION,
        profileSummary: context.profileSummary,
      },
      message: "No verified unadopted problems are currently available for recommendation.",
    };
  }

  if (!context.profileSummary.hasUsefulSignals && !includeGeneral) {
    return {
      recommendationType: "general",
      recommendations: [],
      pagination: { total: 0, page: safePage, limit: safeLimit, totalPages: 0 },
      meta: {
        limit: safeLimit,
        totalEligibleProblems: eligibleProblems.length,
        candidatesEvaluated: 0,
        cached: false,
        isFallback: false,
        aiStatus: "incomplete_profile",
        recommendationType: "general",
        recommendationVersion: RECOMMENDATION_VERSION,
        profileSummary: context.profileSummary,
      },
      message:
        "Complete your student profile (department, skills, or interests) to receive personalized AI recommendations.",
    };
  }

  const problemPoolSignature = hashValue(
    eligibleProblems.map(
      (p) => `${p._id}:${p.updatedAt ? new Date(p.updatedAt).getTime() : 0}`
    )
  );

  const cacheKey = `${String(userId)}:${safePage}:${safeLimit}:${category}:${difficulty}:${sortBy}:${experiment}:${includeGeneral}`;
  const persistentCacheKey = `rec:${cacheKey}`;
  let cachedEntry = recommendationCache.get(cacheKey);
  const now = Date.now();
  const lastRefresh = refreshCooldownMap.get(String(userId)) || 0;
  const withinCooldown =
    forceRefresh && now - lastRefresh < RECOMMENDATION_LIMITS.refreshCooldownMs;

  if (
    !cachedEntry &&
    (!forceRefresh || withinCooldown) &&
    mongoose.connection.readyState === 1
  ) {
    try {
      const dbCached = await AICache.findOne({
        cacheKey: persistentCacheKey,
        expiresAt: { $gt: new Date(now) },
      }).lean();
      if (dbCached?.payload) {
        cachedEntry = {
          ...dbCached.payload,
          expiresAt: new Date(dbCached.expiresAt).getTime(),
        };
        recommendationCache.set(cacheKey, cachedEntry);
      }
    } catch {
      // ignore L2 cache error
    }
  }

  if (
    (!forceRefresh || withinCooldown) &&
    cachedEntry &&
    now < cachedEntry.expiresAt &&
    cachedEntry.profileSignature === context.profileSignature &&
    cachedEntry.problemPoolSignature === problemPoolSignature &&
    cachedEntry.version === RECOMMENDATION_VERSION
  ) {
    await recordAICacheHit({
      feature: "problem_recommendation",
      model: "hybrid_v3",
      userId,
    });
    return {
      recommendationType: cachedEntry.recommendationType,
      recommendations: cachedEntry.recommendations,
      pagination: cachedEntry.pagination,
      meta: { ...cachedEntry.meta, cached: true },
      message: withinCooldown
        ? "Showing recent recommendations (refresh cooldown active)."
        : "Problem recommendations retrieved from cache.",
    };
  }

  if (forceRefresh) {
    refreshCooldownMap.set(String(userId), now);
  }

  // Cold-start Scenario D (general fallback when includeGeneral=true and profile has no signals)
  if (!context.profileSummary.hasUsefulSignals && includeGeneral) {
    const urgencyRank = { emergency: 4, urgent: 3, moderate: 2, low: 1 };
    const generalItems = eligibleProblems
      .map((p) => ({
        problemId: String(p._id),
        title: p.title,
        shortDescription: formatShortDescription(p.description, 220),
        category: p.category,
        subCategory: p.subCategory || [],
        departments: p.departments || [],
        problemType: p.problemType,
        severity: p.severity,
        urgency: p.urgency,
        locationType: p.locationType,
        approxNoPeopleAffected: p.approxNoPeopleAffected || 0,
        problemPhoto: p.problemPhoto,
        matchScore: null,
        relevanceScore: null,
        factorScores: {
          skills: null,
          interests: null,
          previousProjects: null,
          department: null,
          difficulty: null,
          interaction: null,
        },
        matchedSkills: [],
        matchingSkills: [],
        missingSkills: cleanStringArray(p.skills, 6),
        suggestedSkills: cleanStringArray(p.skills, 6),
        experienceCompatibility: "Insufficient information",
        matchType: "general",
        explanations: [
          {
            factor: "general",
            text: "Verified community problem. Complete your profile for personalized scoring.",
            evidence: [p.category],
            contribution: 0,
          },
        ],
        explanation:
          "Verified community problem. Complete your profile for personalized scoring.",
        userFeedback: context.feedbackByProblem.get(String(p._id)) || null,
        recommendationVersion: RECOMMENDATION_VERSION,
        isFallback: true,
        _urgency: urgencyRank[p.urgency] || 1,
        _createdAtMs: p.createdAt ? new Date(p.createdAt).getTime() : 0,
      }))
      .sort((a, b) => b._urgency - a._urgency || b._createdAtMs - a._createdAtMs);

    const pagedGeneral = generalItems
      .slice((safePage - 1) * safeLimit, safePage * safeLimit)
      .map(({ _urgency, _createdAtMs, ...rest }) => rest);

    return {
      recommendationType: "general",
      recommendations: pagedGeneral,
      pagination: {
        total: generalItems.length,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.ceil(generalItems.length / safeLimit),
      },
      meta: {
        limit: safeLimit,
        totalEligibleProblems: eligibleProblems.length,
        candidatesEvaluated: eligibleProblems.length,
        cached: false,
        isFallback: true,
        aiStatus: "incomplete_profile",
        recommendationType: "general",
        recommendationVersion: RECOMMENDATION_VERSION,
        profileSummary: context.profileSummary,
      },
      message:
        "Complete your profile (department, skills, or interests) for personalized recommendations. Showing general verified problems.",
    };
  }

  const embDocs = await ProblemEmbedding.find({
    problem: { $in: eligibleProblems.map((p) => p._id) },
    status: "ready",
  })
    .select("problem embedding")
    .lean();
  const embMap = new Map(embDocs.map((d) => [String(d.problem), d.embedding]));

  const weights = resolveExperimentWeights(experiment);
  const evaluated = eligibleProblems.map((p) =>
    evaluateSingleProblemForStudent(
      context,
      p,
      embMap.get(String(p._id)) || null,
      weights
    )
  );

  let ordered = applyDiversityAndTieBreak(evaluated, safePage * safeLimit);
  if (sortBy === "newest") {
    ordered = [...evaluated].sort((a, b) => b._createdAtMs - a._createdAtMs);
  }

  const total = evaluated.length;
  const paged = ordered
    .slice((safePage - 1) * safeLimit, safePage * safeLimit)
    .map(({ _createdAtMs, _vec, ...rest }) => rest);

  const pagination = {
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.ceil(total / safeLimit),
  };

  const meta = {
    limit: safeLimit,
    totalEligibleProblems: eligibleProblems.length,
    candidatesEvaluated: evaluated.length,
    cached: false,
    isFallback: false,
    aiStatus: "ok",
    recommendationType: context.recommendationType,
    recommendationVersion: RECOMMENDATION_VERSION,
    weights,
    generatedAt: new Date().toISOString(),
    profileSummary: context.profileSummary,
  };

  if (recommendationCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = recommendationCache.keys().next().value;
    if (oldestKey) recommendationCache.delete(oldestKey);
  }

  const cacheEntry = {
    recommendationType: context.recommendationType,
    recommendations: paged,
    pagination,
    meta,
    expiresAt: now + RECOMMENDATION_LIMITS.cacheTtlMs,
    profileSignature: context.profileSignature,
    problemPoolSignature,
    version: RECOMMENDATION_VERSION,
  };
  recommendationCache.set(cacheKey, cacheEntry);

  if (mongoose.connection.readyState === 1) {
    AICache.findOneAndUpdate(
      { cacheKey: persistentCacheKey },
      {
        $set: {
          cacheKey: persistentCacheKey,
          feature: "problem_recommendation",
          model: "hybrid_v3",
          payload: cacheEntry,
          expiresAt: new Date(cacheEntry.expiresAt),
        },
      },
      { upsert: true }
    ).catch(() => {});
  }

  return {
    recommendationType: context.recommendationType,
    recommendations: paged,
    pagination,
    meta,
    message: "Problem recommendations generated successfully.",
  };
}

export async function getRecommendationExplanationForProblem(userId, problemId) {
  const problem = await Problem.findOne({
    _id: problemId,
    isDeleted: false,
    verificationStatus: "verified",
  })
    .select(
      "title description category subCategory departments tags technologies problemType severity urgency locationType approxNoPeopleAffected problemPhoto skills createdAt"
    )
    .lean();

  if (!problem) return null;

  const [context, embDoc] = await Promise.all([
    buildStudentRecommendationContext(userId, { withEmbeddings: true }),
    ProblemEmbedding.findOne({ problem: problemId, status: "ready" })
      .select("embedding")
      .lean(),
  ]);

  const weights = resolveExperimentWeights("default");
  const evaluated = evaluateSingleProblemForStudent(
    context,
    problem,
    embDoc?.embedding || null,
    weights
  );
  const { _createdAtMs, _vec, ...clean } = evaluated;
  return {
    ...clean,
    weights,
    recommendationType: context.recommendationType,
  };
}

export async function getSkillGapsForProblem(userId, problemId) {
  const problem = await Problem.findOne({
    _id: problemId,
    isDeleted: false,
  })
    .select("title category skills technologies")
    .lean();

  if (!problem) return null;

  const context = await buildStudentRecommendationContext(userId, {
    withEmbeddings: false,
  });

  const skillRes = computeSkillCompatibility({
    studentSkills: context.academicProfile.skills,
    requiredSkills: problem.skills || [],
    optionalSkills: problem.technologies || [],
  });

  return {
    problemId: String(problem._id),
    title: problem.title,
    category: problem.category,
    ...skillRes,
  };
}
