import {
  RELATED_SKILLS_MAP,
  SKILL_ALIASES,
} from "../config/recommendation.config.js";

export function normalizeSkillName(raw) {
  const cleaned = String(raw || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  return SKILL_ALIASES[cleaned] || cleaned;
}

export function normalizeSkillList(list = []) {
  if (!Array.isArray(list)) return [];
  const seen = new Map();
  for (const item of list) {
    const rawName = typeof item === "string" ? item : item?.name;
    const display = String(rawName || "").trim();
    const norm = normalizeSkillName(display);
    if (!norm || seen.has(norm)) continue;
    seen.set(norm, {
      normalized: norm,
      display,
      level: typeof item === "object" && item?.level ? item.level : "intermediate",
    });
  }
  return [...seen.values()];
}

/**
 * Compute skill compatibility, required/optional coverage, and skill gaps
 * deterministically without calling Gemini.
 */
export function computeSkillCompatibility({
  studentSkills = [],
  requiredSkills = [],
  optionalSkills = [],
}) {
  const studentNorms = normalizeSkillList(studentSkills);
  const studentSet = new Set(studentNorms.map((s) => s.normalized));

  const reqNorms = normalizeSkillList(requiredSkills);
  const optNorms = normalizeSkillList(optionalSkills).filter(
    (o) => !reqNorms.some((r) => r.normalized === o.normalized)
  );

  if (reqNorms.length === 0 && optNorms.length === 0) {
    return {
      available: false,
      score: null,
      requiredCoverage: null,
      optionalCoverage: null,
      skillCoveragePercent: null,
      matchedSkills: [],
      relatedMatchedSkills: [],
      missingRequiredSkills: [],
      missingOptionalSkills: [],
      learningPriorities: [],
    };
  }

  if (studentNorms.length === 0) {
    return {
      available: false,
      score: null,
      requiredCoverage: 0,
      optionalCoverage: optNorms.length > 0 ? 0 : null,
      skillCoveragePercent: 0,
      matchedSkills: [],
      relatedMatchedSkills: [],
      missingRequiredSkills: reqNorms.map((r) => r.display),
      missingOptionalSkills: optNorms.map((o) => o.display),
      learningPriorities: [
        ...reqNorms.map((r) => ({ skill: r.display, priority: "required" })),
        ...optNorms.map((o) => ({ skill: o.display, priority: "optional" })),
      ].slice(0, 6),
    };
  }

  const isRelatedMatch = (targetNorm) => {
    const relatedTargets = RELATED_SKILLS_MAP[targetNorm] || [];
    for (const rel of relatedTargets) {
      if (studentSet.has(normalizeSkillName(rel))) return true;
    }
    for (const stu of studentSet) {
      const stuRelated = RELATED_SKILLS_MAP[stu] || [];
      if (stuRelated.some((r) => normalizeSkillName(r) === targetNorm)) return true;
    }
    return false;
  };

  const matchedSkills = [];
  const relatedMatchedSkills = [];
  const missingRequiredSkills = [];
  let reqPoints = 0;

  for (const req of reqNorms) {
    if (studentSet.has(req.normalized)) {
      matchedSkills.push(req.display);
      reqPoints += 1;
    } else if (isRelatedMatch(req.normalized)) {
      relatedMatchedSkills.push(req.display);
      reqPoints += 0.6;
    } else {
      missingRequiredSkills.push(req.display);
    }
  }

  const missingOptionalSkills = [];
  let optPoints = 0;
  for (const opt of optNorms) {
    if (studentSet.has(opt.normalized)) {
      matchedSkills.push(opt.display);
      optPoints += 1;
    } else if (isRelatedMatch(opt.normalized)) {
      relatedMatchedSkills.push(opt.display);
      optPoints += 0.5;
    } else {
      missingOptionalSkills.push(opt.display);
    }
  }

  const requiredCoverage =
    reqNorms.length > 0 ? Number((reqPoints / reqNorms.length).toFixed(4)) : null;
  const optionalCoverage =
    optNorms.length > 0 ? Number((optPoints / optNorms.length).toFixed(4)) : null;

  let combinedScore = 0;
  if (requiredCoverage !== null && optionalCoverage !== null) {
    combinedScore = requiredCoverage * 0.8 + optionalCoverage * 0.2;
  } else if (requiredCoverage !== null) {
    combinedScore = requiredCoverage;
  } else if (optionalCoverage !== null) {
    combinedScore = optionalCoverage;
  }

  const skillCoveragePercent = Math.round(
    ((matchedSkills.length + relatedMatchedSkills.length * 0.5) /
      Math.max(1, reqNorms.length + optNorms.length)) *
      100
  );

  const learningPriorities = [
    ...missingRequiredSkills.map((skill) => ({ skill, priority: "required" })),
    ...missingOptionalSkills.map((skill) => ({ skill, priority: "optional" })),
  ].slice(0, 6);

  return {
    available: true,
    score: Number(Math.max(0, Math.min(1, combinedScore)).toFixed(4)),
    requiredCoverage,
    optionalCoverage,
    skillCoveragePercent: Math.max(0, Math.min(100, skillCoveragePercent)),
    matchedSkills,
    relatedMatchedSkills,
    missingRequiredSkills,
    missingOptionalSkills,
    learningPriorities,
  };
}
