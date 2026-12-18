import crypto from "crypto";
import { Profile } from "../models/profile.models.js";
import { StudentProfile } from "../models/student-profile.models.js";
import { Team } from "../models/team-models.js";
import { Project } from "../models/project.models.js";
import { Problem } from "../models/problem.models.js";
import {
  RecommendationFeedback,
  RECOMMENDATION_FEEDBACK_TYPES,
} from "../models/recommendation-feedback.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";
import { generateGeminiJson } from "./gemini.service.js";

const CACHE_TTL_MS = 15 * 60 * 1000;
const REFRESH_COOLDOWN_MS = 10 * 1000;
const MAX_CACHE_ENTRIES = 500;
const MAX_CANDIDATES_FOR_AI = 20;

const recommendationCache = new Map();
const refreshCooldownMap = new Map();

const VALID_MATCH_TYPES = [
  "technical_fit",
  "research_alignment",
  "interdisciplinary",
  "skill_growth",
];

const RECOMMENDATION_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    recommendations: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          problemId: { type: "STRING" },
          relevanceScore: { type: "INTEGER" },
          matchType: { type: "STRING" },
          explanation: { type: "STRING" },
          matchingSkills: {
            type: "ARRAY",
            items: { type: "STRING" },
          },
          suggestedSkills: {
            type: "ARRAY",
            items: { type: "STRING" },
          },
        },
        required: [
          "problemId",
          "relevanceScore",
          "matchType",
          "explanation",
          "matchingSkills",
          "suggestedSkills",
        ],
      },
    },
  },
  required: ["recommendations"],
};

function hashValue(val) {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

function cleanStringArray(arr, maxItems = 12) {
  if (!Array.isArray(arr)) return [];
  return [...new Set(arr.map((v) => String(v || "").trim()).filter(Boolean))].slice(0, maxItems);
}

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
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

export function invalidateRecommendationCache(userId) {
  if (userId) {
    const prefix = `${String(userId)}:`;
    for (const key of recommendationCache.keys()) {
      if (key.startsWith(prefix)) {
        recommendationCache.delete(key);
      }
    }
  } else {
    recommendationCache.clear();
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

/**
 * Gather academic, skill, interest, project history, and feedback signals
 * without including personal/contact PII.
 */
export async function buildStudentRecommendationContext(userId) {
  const [profile, teams, adoptedProblems, feedbackDocs] = await Promise.all([
    Profile.findOne({ user: userId })
      .select("bio roleProfile roleProfileModel student_profile")
      .lean(),
    Team.find({ $or: [{ leader: userId }, { teamMembers: userId }] })
      .select("_id")
      .lean(),
    Problem.find({ adoptedBy: userId, isDeleted: false })
      .select("_id title category subCategory problemType skills")
      .lean(),
    RecommendationFeedback.find({ user: userId })
      .select("problem feedback problemCategory updatedAt")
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
    .select("projectName objective technologies status problem")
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
      const delta = fb.feedback === "interested" ? 4 : -4;
      categoryBias.set(
        fb.problemCategory,
        (categoryBias.get(fb.problemCategory) || 0) + delta
      );
    }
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

  const previousProjects = projects.map((p) => ({
    projectName: p.projectName,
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

  const profileSummary = {
    department: academicProfile.department,
    degree: academicProfile.degree,
    currentYear: academicProfile.currentYear,
    skillCount: skills.length,
    interestCount: interests.length + researchInterests.length + preferredDomains.length,
    projectCount: previousProjects.length,
    hasProfile: Boolean(studentProfile),
    hasUsefulSignals,
  };

  const feedbackSignature = feedbackDocs
    .map((f) => `${f.problem}:${f.feedback}`)
    .sort()
    .join("|");

  return {
    academicProfile,
    profileSummary,
    excludedProblemIds,
    feedbackByProblem,
    categoryBias,
    profileSignature: hashValue({ academicProfile, feedbackSignature }),
  };
}

function buildWeightedStudentTokens(academicProfile) {
  const tokenWeights = new Map();
  const addTokens = (tokens, weight) => {
    for (const t of tokens) {
      tokenWeights.set(t, Math.max(tokenWeights.get(t) || 0, weight));
    }
  };

  const levelWeight = { advanced: 3.5, intermediate: 2.5, beginner: 1.5 };
  for (const s of academicProfile.skills) {
    addTokens(tokenize(s.name), levelWeight[s.level] || 2.5);
  }
  addTokens(academicProfile.researchInterests.flatMap(tokenize), 3.0);
  addTokens(academicProfile.preferredDomains.flatMap(tokenize), 2.5);
  addTokens(academicProfile.interests.flatMap(tokenize), 2.5);
  addTokens(
    academicProfile.previousProjects.flatMap((p) => [
      ...tokenize(p.projectName),
      ...p.technologies.flatMap(tokenize),
      ...tokenize(p.problemCategory),
    ]),
    2.2
  );
  addTokens(tokenize(academicProfile.department), 1.8);
  addTokens(tokenize(academicProfile.bio), 1.4);

  return tokenWeights;
}

/**
 * Multi-factor candidate scoring with category diversification.
 */
export function scoreAndDiversifyCandidates(
  context,
  eligibleProblems,
  maxCandidates = MAX_CANDIDATES_FOR_AI
) {
  const tokenWeights = buildWeightedStudentTokens(context.academicProfile);
  const urgencyWeight = { emergency: 4, urgent: 3, moderate: 2, low: 1 };

  const scored = eligibleProblems.map((problem) => {
    const pid = String(problem._id);
    const problemTokens = new Map();
    const register = (list, displayList = []) => {
      for (const tok of list) {
        if (!problemTokens.has(tok)) problemTokens.set(tok, tok);
      }
      for (const raw of displayList) {
        const clean = String(raw || "").trim();
        for (const tok of tokenize(clean)) {
          problemTokens.set(tok, clean);
        }
      }
    };

    register(tokenize(problem.title));
    register(tokenize(formatShortDescription(problem.description, 400)));
    register(tokenize(problem.category));
    register(tokenize(problem.problemType));
    register([], problem.subCategory || []);
    register([], problem.skills || []);
    register([], problem.impact?.areas || []);

    let overlapScore = 0;
    const matchedLabels = new Set();
    for (const [tok, weight] of tokenWeights.entries()) {
      if (problemTokens.has(tok)) {
        overlapScore += weight * 6;
        matchedLabels.add(problemTokens.get(tok));
      }
    }

    const fb = context.feedbackByProblem.get(pid);
    let feedbackScore = 0;
    if (fb === "interested") feedbackScore = 15;
    else if (fb === "not_interested" || fb === "not_relevant") feedbackScore = -40;

    const catBias = context.categoryBias.get(problem.category) || 0;
    const urgencyBoost = urgencyWeight[problem.urgency] || 1;
    const totalScore = overlapScore + feedbackScore + catBias + urgencyBoost;

    return {
      problem,
      score: totalScore,
      matchedLabels: [...matchedLabels].slice(0, 5),
      userFeedback: fb || null,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  if (scored.length <= maxCandidates) {
    return scored;
  }

  // Round-robin category diversification among top-ranked candidates
  const selected = [];
  const selectedIds = new Set();
  const perCategoryCap = Math.max(3, Math.ceil(maxCandidates / 4));
  const categoryCounts = new Map();

  for (const item of scored) {
    if (selected.length >= maxCandidates) break;
    const cat = item.problem.category || "other";
    const count = categoryCounts.get(cat) || 0;
    if (count < perCategoryCap) {
      selected.push(item);
      selectedIds.add(String(item.problem._id));
      categoryCounts.set(cat, count + 1);
    }
  }

  for (const item of scored) {
    if (selected.length >= maxCandidates) break;
    if (!selectedIds.has(String(item.problem._id))) {
      selected.push(item);
    }
  }

  return selected;
}

function buildGeminiPrompt(academicProfile, scoredCandidates, limit) {
  const compactProblems = scoredCandidates.map(({ problem, userFeedback }) => ({
    problemId: String(problem._id),
    title: problem.title,
    shortDescription: formatShortDescription(problem.description, 220),
    category: problem.category,
    subCategory: cleanStringArray(problem.subCategory, 4),
    problemType: problem.problemType,
    severity: problem.severity,
    urgency: problem.urgency,
    locationType: problem.locationType,
    requiredOrAssessedSkills: cleanStringArray(problem.skills, 8),
    impactAreas: cleanStringArray(problem.impact?.areas, 4),
    ...(userFeedback ? { priorStudentSignal: userFeedback } : {}),
  }));

  const systemInstruction =
    "You are an academic project advisor for SolveSphere. Recommend the most relevant verified real-world problems for a student. " +
    "Evaluate ALL profile dimensions: department, skills (with proficiency), research interests, preferred domains, bio, and previous project technologies. " +
    "Prioritize interdisciplinary opportunities where the student's technical skills solve domain problems (e.g., software/AI/IoT for environmental or water challenges, engineering for smart infrastructure or renewable energy). " +
    "Ensure topical diversity across categories and matchType values ('technical_fit', 'research_alignment', 'interdisciplinary', 'skill_growth') instead of returning nearly identical problems. " +
    "If priorStudentSignal is 'not_interested' or 'not_relevant', strongly deprioritize that problem unless no stronger alternatives exist. " +
    "Only use problemIds from candidateProblems. Never invent IDs. " +
    "Write specific 1-2 sentence explanations naming the student's actual skills/interests/past experience and how they connect to the problem.";

  const prompt = JSON.stringify({
    task: `Select and rank up to ${limit} diverse, high-fit problems for this student.`,
    studentProfile: academicProfile,
    candidateProblems: compactProblems,
  });

  return { systemInstruction, prompt };
}

function validateAndDiversifyRecommendations(rawData, candidateMap, feedbackMap, limit) {
  const items = Array.isArray(rawData?.recommendations) ? rawData.recommendations : null;
  if (!items) return null;

  const seen = new Set();
  const validated = [];

  for (const item of items) {
    const pid = String(item?.problemId || "").trim();
    if (!pid || seen.has(pid) || !candidateMap.has(pid)) {
      continue;
    }
    seen.add(pid);

    const { problem } = candidateMap.get(pid);
    const rawScore = Number(item.relevanceScore);
    const relevanceScore = Number.isFinite(rawScore)
      ? Math.max(0, Math.min(100, Math.round(rawScore)))
      : 50;

    const matchType = VALID_MATCH_TYPES.includes(item.matchType)
      ? item.matchType
      : "technical_fit";

    const explanation =
      typeof item.explanation === "string" && item.explanation.trim()
        ? item.explanation.trim().slice(0, 420)
        : "Aligned with your academic background and technical interests.";

    validated.push({
      problemId: pid,
      title: problem.title,
      shortDescription: formatShortDescription(problem.description, 220),
      category: problem.category,
      subCategory: problem.subCategory || [],
      problemType: problem.problemType,
      severity: problem.severity,
      urgency: problem.urgency,
      locationType: problem.locationType,
      approxNoPeopleAffected: problem.approxNoPeopleAffected || 0,
      problemPhoto: problem.problemPhoto,
      relevanceScore,
      matchType,
      explanation,
      matchingSkills: cleanStringArray(item.matchingSkills, 6),
      suggestedSkills: cleanStringArray(item.suggestedSkills, 6),
      userFeedback: feedbackMap.get(pid) || null,
      isFallback: false,
    });
  }

  validated.sort((a, b) => b.relevanceScore - a.relevanceScore);

  if (limit >= 4 && validated.length > limit) {
    const diversified = [];
    const deferred = [];
    const catCount = new Map();
    for (const rec of validated) {
      const c = catCount.get(rec.category) || 0;
      if (c < 2 && diversified.length < limit) {
        diversified.push(rec);
        catCount.set(rec.category, c + 1);
      } else {
        deferred.push(rec);
      }
    }
    while (diversified.length < limit && deferred.length > 0) {
      diversified.push(deferred.shift());
    }
    return diversified;
  }

  return validated.slice(0, limit);
}

function buildTransparentFallback(scoredCandidates, limit) {
  return scoredCandidates.slice(0, limit).map(({ problem, matchedLabels, userFeedback }) => ({
    problemId: String(problem._id),
    title: problem.title,
    shortDescription: formatShortDescription(problem.description, 220),
    category: problem.category,
    subCategory: problem.subCategory || [],
    problemType: problem.problemType,
    severity: problem.severity,
    urgency: problem.urgency,
    locationType: problem.locationType,
    approxNoPeopleAffected: problem.approxNoPeopleAffected || 0,
    problemPhoto: problem.problemPhoto,
    relevanceScore: null,
    matchType: "keyword_match",
    explanation: null,
    matchingSkills: matchedLabels,
    suggestedSkills: cleanStringArray(problem.skills, 6),
    userFeedback: userFeedback || null,
    isFallback: true,
  }));
}

export async function getRecommendationsForStudent(
  userId,
  { limit = 5, forceRefresh = false } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 5, 1), 15);
  const context = await buildStudentRecommendationContext(userId);

  const eligibleFilter = {
    verificationStatus: "verified",
    isDeleted: false,
    isRejected: { $ne: true },
    isAdopted: { $ne: true },
    adoptedBy: { $ne: userId },
    ...(context.excludedProblemIds.size > 0
      ? { _id: { $nin: [...context.excludedProblemIds] } }
      : {}),
  };

  const eligibleProblems = await Problem.find(eligibleFilter)
    .select(
      "title description category subCategory problemType severity urgency locationType approxNoPeopleAffected problemPhoto skills impact createdAt updatedAt"
    )
    .sort({ createdAt: -1 })
    .lean();

  if (eligibleProblems.length === 0) {
    return {
      recommendations: [],
      meta: {
        limit: safeLimit,
        totalEligibleProblems: 0,
        candidatesEvaluated: 0,
        cached: false,
        isFallback: false,
        aiStatus: "no_eligible_problems",
        profileSummary: context.profileSummary,
      },
      message: "No verified unadopted problems are currently available for recommendation.",
    };
  }

  const problemPoolSignature = hashValue(
    eligibleProblems.map((p) => `${p._id}:${p.updatedAt ? new Date(p.updatedAt).getTime() : 0}`)
  );

  const cacheKey = `${String(userId)}:${safeLimit}`;
  const cachedEntry = recommendationCache.get(cacheKey);
  const now = Date.now();
  const lastRefresh = refreshCooldownMap.get(String(userId)) || 0;
  const withinCooldown = forceRefresh && now - lastRefresh < REFRESH_COOLDOWN_MS;

  if (
    (!forceRefresh || withinCooldown) &&
    cachedEntry &&
    now < cachedEntry.expiresAt &&
    cachedEntry.profileSignature === context.profileSignature &&
    cachedEntry.problemPoolSignature === problemPoolSignature
  ) {
    return {
      recommendations: cachedEntry.recommendations,
      meta: {
        ...cachedEntry.meta,
        cached: true,
      },
      message: withinCooldown
        ? "Showing recent recommendations (refresh cooldown active)."
        : "Problem recommendations retrieved from cache.",
    };
  }

  if (!context.profileSummary.hasUsefulSignals) {
    return {
      recommendations: [],
      meta: {
        limit: safeLimit,
        totalEligibleProblems: eligibleProblems.length,
        candidatesEvaluated: 0,
        cached: false,
        isFallback: false,
        aiStatus: "incomplete_profile",
        profileSummary: context.profileSummary,
      },
      message:
        "Complete your student profile (department, skills, or interests) to receive personalized AI recommendations.",
    };
  }

  if (forceRefresh) {
    refreshCooldownMap.set(String(userId), now);
  }

  const scoredCandidates = scoreAndDiversifyCandidates(
    context,
    eligibleProblems,
    MAX_CANDIDATES_FOR_AI
  );
  const candidateMap = new Map(
    scoredCandidates.map((entry) => [String(entry.problem._id), entry])
  );

  const { systemInstruction, prompt } = buildGeminiPrompt(
    context.academicProfile,
    scoredCandidates,
    safeLimit
  );

  const aiResult = await generateGeminiJson({
    systemInstruction,
    prompt,
    responseSchema: RECOMMENDATION_RESPONSE_SCHEMA,
  });

  if (!aiResult.ok) {
    const fallbackItems = buildTransparentFallback(scoredCandidates, safeLimit);
    return {
      recommendations: fallbackItems,
      meta: {
        limit: safeLimit,
        totalEligibleProblems: eligibleProblems.length,
        candidatesEvaluated: scoredCandidates.length,
        cached: false,
        isFallback: true,
        aiStatus: `fallback_${aiResult.reason}`,
        profileSummary: context.profileSummary,
      },
      message: `${aiResult.message} Showing profile keyword matches instead.`,
    };
  }

  const validated = validateAndDiversifyRecommendations(
    aiResult.data,
    candidateMap,
    context.feedbackByProblem,
    safeLimit
  );

  if (!validated) {
    const fallbackItems = buildTransparentFallback(scoredCandidates, safeLimit);
    return {
      recommendations: fallbackItems,
      meta: {
        limit: safeLimit,
        totalEligibleProblems: eligibleProblems.length,
        candidatesEvaluated: scoredCandidates.length,
        cached: false,
        isFallback: true,
        aiStatus: "fallback_invalid_schema",
        profileSummary: context.profileSummary,
      },
      message: "AI recommendation response was invalid. Showing profile keyword matches instead.",
    };
  }

  const meta = {
    limit: safeLimit,
    totalEligibleProblems: eligibleProblems.length,
    candidatesEvaluated: scoredCandidates.length,
    cached: false,
    isFallback: false,
    aiStatus: "ok",
    model: aiResult.model,
    generatedAt: new Date().toISOString(),
    profileSummary: context.profileSummary,
  };

  if (recommendationCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = recommendationCache.keys().next().value;
    if (oldestKey) recommendationCache.delete(oldestKey);
  }

  recommendationCache.set(cacheKey, {
    recommendations: validated,
    meta,
    expiresAt: now + CACHE_TTL_MS,
    profileSignature: context.profileSignature,
    problemPoolSignature,
  });

  return {
    recommendations: validated,
    meta,
    message: "Problem recommendations generated successfully.",
  };
}
