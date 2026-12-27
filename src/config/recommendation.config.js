export const RECOMMENDATION_VERSION = "v3.0";

function parseWeight(envKey, fallback) {
  const n = Number(process.env[envKey]);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function getDefaultRecommendationWeights() {
  return {
    skills: parseWeight("REC_WEIGHT_SKILLS", 0.30),
    interests: parseWeight("REC_WEIGHT_INTERESTS", 0.25),
    previousProjects: parseWeight("REC_WEIGHT_PROJECTS", 0.20),
    department: parseWeight("REC_WEIGHT_DEPARTMENT", 0.15),
    difficulty: parseWeight("REC_WEIGHT_DIFFICULTY", 0.05),
    interaction: parseWeight("REC_WEIGHT_INTERACTION", 0.05),
  };
}

export const EXPERIMENT_WEIGHT_PRESETS = {
  default: () => getDefaultRecommendationWeights(),
  no_projects: () => ({ ...getDefaultRecommendationWeights(), previousProjects: 0 }),
  no_interests: () => ({ ...getDefaultRecommendationWeights(), interests: 0 }),
  no_interaction: () => ({ ...getDefaultRecommendationWeights(), interaction: 0 }),
  no_department: () => ({ ...getDefaultRecommendationWeights(), department: 0 }),
};

export function resolveExperimentWeights(experiment = "default") {
  const fn = EXPERIMENT_WEIGHT_PRESETS[experiment] || EXPERIMENT_WEIGHT_PRESETS.default;
  return fn();
}

export const RECOMMENDATION_LIMITS = {
  candidatePoolLimit: Math.min(Math.max(parseWeight("REC_CANDIDATE_POOL_LIMIT", 120), 20), 300),
  maxProjectsPerStudent: Math.min(Math.max(parseWeight("REC_MAX_PROJECTS", 3), 1), 5),
  maxPerCategoryInTopK: Math.min(Math.max(parseWeight("REC_MAX_PER_CATEGORY", 2), 1), 5),
  nearDuplicateSemanticThreshold: 0.9,
  cacheTtlMs: parseWeight("REC_CACHE_TTL_MS", 15 * 60 * 1000),
  refreshCooldownMs: parseWeight("REC_REFRESH_COOLDOWN_MS", 10 * 1000),
  maxInteractionBoost: 0.35,
  maxInteractionPenalty: 0.45,
};

/*
  Controlled skill alias dictionary.
  Keys and values are lowercase normalized tokens.
  Note: Java and JavaScript are intentionally kept completely separate.
 */
export const SKILL_ALIASES = {
  react: "react",
  "react.js": "react",
  reactjs: "react",
  node: "node.js",
  "node.js": "node.js",
  nodejs: "node.js",
  express: "express.js",
  "express.js": "express.js",
  expressjs: "express.js",
  mongo: "mongodb",
  mongodb: "mongodb",
  postgres: "postgresql",
  postgresql: "postgresql",
  js: "javascript",
  javascript: "javascript",
  ts: "typescript",
  typescript: "typescript",
  py: "python",
  python: "python",
  ml: "machine learning",
  "machine learning": "machine learning",
  ai: "artificial intelligence",
  "artificial intelligence": "artificial intelligence",
  dl: "deep learning",
  "deep learning": "deep learning",
  cv: "computer vision",
  "computer vision": "computer vision",
  nlp: "natural language processing",
  "natural language processing": "natural language processing",
  iot: "iot",
  "internet of things": "iot",
  rest: "rest apis",
  "rest api": "rest apis",
  "rest apis": "rest apis",
  "restful apis": "rest apis",
  cad: "cad",
  autocad: "cad",
  solidworks: "cad",
  gis: "gis",
  qgis: "gis",
  arcgis: "gis",
  html5: "html",
  html: "html",
  css3: "css",
  css: "css",
  tailwind: "tailwindcss",
  tailwindcss: "tailwindcss",
  next: "next.js",
  "next.js": "next.js",
  nextjs: "next.js",
  java: "java",
  "c++": "c++",
  cpp: "c++",
  "c#": "csharp",
  csharp: "csharp",
  flutter: "flutter",
  "react native": "react native",
  docker: "docker",
  kubernetes: "kubernetes",
  k8s: "kubernetes",
};

/*
  Controlled related-skill relationships (partial credit, never treated as exact aliases).
 */
export const RELATED_SKILLS_MAP = {
  react: ["javascript", "typescript", "next.js", "html", "css", "web development", "ui/ux design"],
  "node.js": ["express.js", "javascript", "typescript", "rest apis", "mongodb", "postgresql"],
  "express.js": ["node.js", "rest apis", "javascript", "backend development"],
  mongodb: ["nosql", "database design", "node.js"],
  postgresql: ["sql", "database design", "mysql"],
  python: ["machine learning", "data analysis", "data science", "computer vision", "django", "flask"],
  "machine learning": ["python", "deep learning", "data science", "artificial intelligence", "computer vision"],
  "computer vision": ["python", "machine learning", "deep learning", "opencv", "image processing"],
  iot: ["embedded systems", "esp32", "arduino", "sensors", "mqtt", "sensor integration"],
  "embedded systems": ["iot", "esp32", "arduino", "microcontrollers", "c", "c++"],
  cad: ["mechanical design", "manufacturing", "3d modeling", "structural analysis"],
};

/**
 * Configurable department-to-domain/category relevance mappings.
 * Used as a ranking signal, never as a hard filter.
 */
export const DEPARTMENT_DOMAIN_MAP = {
  "computer engineering": {
    categories: ["technology", "education", "public_safety", "healthcare", "transportation", "governance"],
    keywords: ["software", "ai", "data", "automation", "web", "mobile", "cybersecurity", "iot", "analytics"],
  },
  "information technology": {
    categories: ["technology", "education", "governance", "finance", "public_safety", "healthcare"],
    keywords: ["software", "web", "cloud", "data", "digital", "portal", "automation", "network"],
  },
  "artificial intelligence": {
    categories: ["technology", "healthcare", "agriculture", "transportation", "environment", "public_safety"],
    keywords: ["ai", "machine learning", "computer vision", "nlp", "prediction", "analytics"],
  },
  "civil engineering": {
    categories: ["water", "infrastructure", "transportation", "sanitation", "housing", "disaster_management"],
    keywords: ["water", "pipeline", "drainage", "construction", "road", "bridge", "urban", "structural", "gis"],
  },
  "mechanical engineering": {
    categories: ["energy", "waste_management", "transportation", "infrastructure", "agriculture"],
    keywords: ["manufacturing", "cad", "thermal", "energy", "robotics", "mechanical", "automation", "pump"],
  },
  "electrical engineering": {
    categories: ["energy", "infrastructure", "transportation", "public_safety"],
    keywords: ["power", "grid", "solar", "renewable", "battery", "streetlight", "electrical", "smart meter"],
  },
  "electronics engineering": {
    categories: ["technology", "energy", "agriculture", "healthcare", "water", "disaster_management"],
    keywords: ["embedded", "iot", "sensor", "microcontroller", "esp32", "lora", "hardware", "telemetry"],
  },
  "environmental engineering": {
    categories: ["environment", "water", "sanitation", "waste_management", "agriculture"],
    keywords: ["pollution", "wastewater", "recycling", "sustainability", "air quality", "emission"],
  },
  agriculture: {
    categories: ["agriculture", "water", "environment", "waste_management"],
    keywords: ["crop", "soil", "irrigation", "farmer", "harvest", "pest", "compost"],
  },
  biomedical: {
    categories: ["healthcare", "sanitation", "public_safety"],
    keywords: ["patient", "medical", "diagnosis", "hospital", "health", "wearable"],
  },
};
