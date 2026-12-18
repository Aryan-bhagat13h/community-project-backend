import dotenv from "dotenv";
dotenv.config();

import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import mongoose from "mongoose";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Profile } from "../src/models/profile.models.js";
import { StudentProfile } from "../src/models/student-profile.models.js";
import { Problem } from "../src/models/problem.models.js";
import { RecommendationFeedback } from "../src/models/recommendation-feedback.models.js";
import {
  buildStudentRecommendationContext,
  getRecommendationsForStudent,
  invalidateRecommendationCache,
} from "../src/utils/recommendation.service.js";

const PHOTO_URL = "https://res.cloudinary.com/demo/image/upload/sample.jpg";

async function createAndLoginUser({
  username,
  email,
  fullname,
  role = "student",
  password = "Password123!",
}) {
  const regRes = await request(app).post("/api/v1/users/register").send({
    username,
    email,
    fullname,
    password,
    role,
  });
  expect(regRes.status).toBe(201);

  const loginRes = await request(app).post("/api/v1/users/login").send({
    email,
    password,
  });
  expect(loginRes.status).toBe(200);
  return {
    user: loginRes.body.data.user,
    cookie: loginRes.headers["set-cookie"],
  };
}

async function createStudentWithProfile({
  username,
  email,
  fullname = "Test Student",
  department,
  degree = "B.Tech",
  skills = [],
  interests = [],
  researchInterests = [],
  preferredDomains = [],
  bio = "",
}) {
  const { user, cookie } = await createAndLoginUser({
    username,
    email,
    fullname,
    role: "student",
  });

  const sp = await StudentProfile.create({
    department,
    degree,
    currentYear: 3,
    currentSemester: 5,
    skills,
    interests,
    researchInterests,
    preferredDomains,
  });

  await Profile.create({
    user: user._id,
    name: fullname,
    phone: "9999999999",
    bio,
    roleProfile: sp._id,
    roleProfileModel: "StudentProfile",
    student_profile: sp._id,
  });

  return { user, cookie, studentProfile: sp };
}

async function seedDiverseProblems(reporterId) {
  const defs = [
    {
      title: "AI Traffic Signal Automation",
      description: [
        "Build a Python computer vision and Node.js backend system to automate urban traffic lights and reduce congestion.",
      ],
      category: "transportation",
      subCategory: ["automation", "smart_traffic"],
      problemType: "technical",
      locationType: "urban",
      severity: "high",
      urgency: "urgent",
      skills: ["Python", "AI", "Node.js", "React"],
      verificationStatus: "verified",
    },
    {
      title: "Campus Cybersecurity Phishing Portal",
      description: [
        "Develop a React and Node.js software platform for automated phishing detection and student security awareness.",
      ],
      category: "technology",
      subCategory: ["cybersecurity", "software"],
      problemType: "technical",
      locationType: "campus",
      severity: "moderate",
      urgency: "moderate",
      skills: ["JavaScript", "React", "Node.js", "Cybersecurity"],
      verificationStatus: "verified",
    },
    {
      title: "Rural Water Pipeline Leak Monitoring",
      description: [
        "Design sustainable water management and structural pipeline inspection for rural distribution networks.",
      ],
      category: "water",
      subCategory: ["water_management", "infrastructure"],
      problemType: "infrastructure",
      locationType: "rural",
      severity: "high",
      urgency: "urgent",
      skills: ["Water Management", "Structural Design", "Surveying"],
      verificationStatus: "verified",
    },
    {
      title: "Urban Stormwater Drainage Design",
      description: [
        "Assess urban construction and drainage infrastructure to prevent monsoon flooding in low-lying wards.",
      ],
      category: "infrastructure",
      subCategory: ["construction", "urban_planning"],
      problemType: "infrastructure",
      locationType: "urban",
      severity: "critical",
      urgency: "emergency",
      skills: ["Construction", "Surveying", "Structural Design"],
      verificationStatus: "verified",
    },
    {
      title: "Solar Microgrid Mechanical Tracker",
      description: [
        "Design a low-cost CAD mechanical solar tracking mechanism for rural renewable energy generation and manufacturing.",
      ],
      category: "energy",
      subCategory: ["renewable_energy", "mechanical_design"],
      problemType: "technical",
      locationType: "rural",
      severity: "moderate",
      urgency: "moderate",
      skills: ["CAD", "Mechanical Design", "Manufacturing", "Renewable Energy"],
      verificationStatus: "verified",
    },
    {
      title: "Automated Crop Disease Analytics",
      description: [
        "Use Python data analysis and mobile imaging to help farmers detect crop blight and improve environmental sustainability.",
      ],
      category: "agriculture",
      subCategory: ["sustainability", "crop_health"],
      problemType: "environmental",
      locationType: "rural",
      severity: "high",
      urgency: "urgent",
      skills: ["Python", "Data Analysis", "Agriculture"],
      verificationStatus: "verified",
    },
    // Ineligible problems that MUST be excluded
    {
      title: "Pending Unverified Water Issue",
      description: ["Should never be recommended while pending."],
      category: "water",
      problemType: "environmental",
      locationType: "rural",
      verificationStatus: "pending",
    },
    {
      title: "Rejected Software Issue",
      description: ["Should never be recommended when rejected."],
      category: "technology",
      problemType: "technical",
      locationType: "urban",
      verificationStatus: "rejected",
      isRejected: true,
    },
    {
      title: "Already Adopted AI Problem",
      description: ["Already claimed by another student."],
      category: "technology",
      problemType: "technical",
      locationType: "urban",
      verificationStatus: "verified",
      isAdopted: true,
      adoptedBy: reporterId,
    },
    {
      title: "Soft Deleted Infrastructure Issue",
      description: ["Soft deleted problem."],
      category: "infrastructure",
      problemType: "infrastructure",
      locationType: "urban",
      verificationStatus: "verified",
      isDeleted: true,
    },
  ];

  const created = [];
  for (const d of defs) {
    created.push(
      await Problem.create({
        ...d,
        location: { type: "Point", coordinates: [73.3, 18.1] },
        problemPhoto: PHOTO_URL,
        reportedBy: reporterId,
      })
    );
  }
  return created;
}

describe("AI Problem Recommendation System — Comprehensive Tests", () => {
  afterEach(() => {
    invalidateRecommendationCache();
    vi.restoreAllMocks();
  });

  it("enforces authentication and student-only RBAC on recommendation endpoints", async () => {
    const { cookie: facultyCookie } = await createAndLoginUser({
      username: "rec_faculty",
      email: "rec_faculty@test.com",
      fullname: "Faculty User",
      role: "faculty",
    });
    const { cookie: reporterCookie } = await createAndLoginUser({
      username: "rec_reporter",
      email: "rec_reporter@test.com",
      fullname: "Reporter User",
      role: "reporter",
    });

    const unauthRes = await request(app).get("/api/v1/students/problems/recommendations");
    expect(unauthRes.status).toBe(401);

    const facRes = await request(app)
      .get("/api/v1/students/problems/recommendations")
      .set("Cookie", facultyCookie);
    expect(facRes.status).toBe(403);

    const repRes = await request(app)
      .get("/api/v1/students/problems/recommendations")
      .set("Cookie", reporterCookie);
    expect(repRes.status).toBe(403);

    const fbUnauth = await request(app)
      .post(`/api/v1/students/problems/${new mongoose.Types.ObjectId()}/recommendation-feedback`)
      .send({ feedback: "interested" });
    expect(fbUnauth.status).toBe(401);
  });

  it("validates query limits and feedback payloads properly", async () => {
    const { cookie } = await createStudentWithProfile({
      username: "rec_val_stu",
      email: "rec_val_stu@test.com",
      department: "Computer Engineering",
      skills: [{ name: "JavaScript", level: "intermediate" }],
    });

    for (const badLimit of ["0", "-2", "16", "abc"]) {
      const res = await request(app)
        .get(`/api/v1/students/problems/recommendations?limit=${badLimit}`)
        .set("Cookie", cookie);
      expect(res.status).toBe(400);
    }

    const badPid = await request(app)
      .post("/api/v1/students/problems/not-an-id/recommendation-feedback")
      .set("Cookie", cookie)
      .send({ feedback: "interested" });
    expect(badPid.status).toBe(400);

    const badFb = await request(app)
      .post(`/api/v1/students/problems/${new mongoose.Types.ObjectId()}/recommendation-feedback`)
      .set("Cookie", cookie)
      .send({ feedback: "invalid_type" });
    expect(badFb.status).toBe(400);

    const missingProb = await request(app)
      .post(`/api/v1/students/problems/${new mongoose.Types.ObjectId()}/recommendation-feedback`)
      .set("Cookie", cookie)
      .send({ feedback: "interested" });
    expect(missingProb.status).toBe(404);
  });

  it("handles empty repository and incomplete profile (Scenario E) gracefully", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "rec_rep_empty",
      email: "rec_rep_empty@test.com",
      fullname: "Reporter",
      role: "reporter",
    });

    const { cookie: incompleteCookie } = await createStudentWithProfile({
      username: "rec_incomplete",
      email: "rec_incomplete@test.com",
      department: "",
      degree: "",
      skills: [],
      interests: [],
      researchInterests: [],
      preferredDomains: [],
      bio: "",
    });

    // Empty repository first
    const emptyRepoRes = await request(app)
      .get("/api/v1/students/problems/recommendations")
      .set("Cookie", incompleteCookie);
    expect(emptyRepoRes.status).toBe(200);
    expect(emptyRepoRes.body.data.recommendations).toEqual([]);
    expect(emptyRepoRes.body.data.meta.aiStatus).toBe("no_eligible_problems");

    // Seed problems, then check incomplete profile
    await seedDiverseProblems(reporter._id);
    const incRes = await request(app)
      .get("/api/v1/students/problems/recommendations")
      .set("Cookie", incompleteCookie);
    expect(incRes.status).toBe(200);
    expect(incRes.body.data.recommendations).toEqual([]);
    expect(incRes.body.data.meta.aiStatus).toBe("incomplete_profile");
  });

  it("excludes PII from student recommendation context", async () => {
    const { user } = await createStudentWithProfile({
      username: "rec_pii_stu",
      email: "secret_pii_email@test.com",
      fullname: "Private Full Name",
      department: "Computer Engineering",
      skills: [{ name: "Python", level: "advanced" }],
      interests: ["AI"],
    });

    const ctx = await buildStudentRecommendationContext(user._id);
    const serialized = JSON.stringify(ctx.academicProfile);
    expect(serialized).not.toContain("secret_pii_email@test.com");
    expect(serialized).not.toContain("Private Full Name");
    expect(serialized).not.toContain("9999999999");
    expect(serialized).not.toContain("rec_pii_stu");
  });

  it("provides transparent fallback when Gemini API key is missing, rate-limited, or returns invalid/hallucinated IDs", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "rec_rep_fb",
      email: "rec_rep_fb@test.com",
      fullname: "Reporter",
      role: "reporter",
    });
    await seedDiverseProblems(reporter._id);

    const { cookie } = await createStudentWithProfile({
      username: "rec_fb_stu",
      email: "rec_fb_stu@test.com",
      department: "Computer Engineering",
      skills: [{ name: "Python", level: "advanced" }, { name: "React", level: "intermediate" }],
      interests: ["AI", "automation"],
    });

    // 1. Missing API key fallback
    const savedKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    const noKeyRes = await request(app)
      .get("/api/v1/students/problems/recommendations?limit=3")
      .set("Cookie", cookie);
    expect(noKeyRes.status).toBe(200);
    expect(noKeyRes.body.data.meta.isFallback).toBe(true);
    expect(noKeyRes.body.data.meta.aiStatus).toBe("fallback_missing_api_key");
    expect(noKeyRes.body.data.recommendations.length).toBeGreaterThan(0);
    expect(noKeyRes.body.data.recommendations[0].relevanceScore).toBeNull();
    expect(noKeyRes.body.data.recommendations[0].explanation).toBeNull();

    // 2. Gemini 429 rate-limit fallback
    process.env.GEMINI_API_KEY = "dummy_test_key";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: false,
      status: 429,
    });
    const rateRes = await request(app)
      .get("/api/v1/students/problems/recommendations?limit=3")
      .set("Cookie", cookie);
    expect(rateRes.status).toBe(200);
    expect(rateRes.body.data.meta.isFallback).toBe(true);
    expect(rateRes.body.data.meta.aiStatus).toBe("fallback_rate_limited");

    // 3. Gemini hallucinated problemIds are filtered out; valid ones kept
    const validProblem = await Problem.findOne({ title: "AI Traffic Signal Automation" }).lean();
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    recommendations: [
                      {
                        problemId: "hallucinated_fake_id_999",
                        relevanceScore: 99,
                        matchType: "technical_fit",
                        explanation: "Fake",
                        matchingSkills: ["Python"],
                        suggestedSkills: ["Go"],
                      },
                      {
                        problemId: String(validProblem._id),
                        relevanceScore: 94,
                        matchType: "technical_fit",
                        explanation: "Matches your Python and AI automation background.",
                        matchingSkills: ["Python", "AI"],
                        suggestedSkills: ["Computer Vision"],
                      },
                      {
                        problemId: String(validProblem._id), // duplicate
                        relevanceScore: 80,
                        matchType: "technical_fit",
                        explanation: "Duplicate entry",
                        matchingSkills: ["Python"],
                        suggestedSkills: ["Docker"],
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    const filteredRes = await request(app)
      .get("/api/v1/students/problems/recommendations?limit=3")
      .set("Cookie", cookie);
    expect(filteredRes.status).toBe(200);
    expect(filteredRes.body.data.meta.isFallback).toBe(false);
    expect(filteredRes.body.data.recommendations).toHaveLength(1);
    expect(filteredRes.body.data.recommendations[0].problemId).toBe(String(validProblem._id));

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });

  it("supports feedback, isolation, cache hit/invalidation, and adoption exclusion", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "rec_rep_cache",
      email: "rec_rep_cache@test.com",
      fullname: "Reporter",
      role: "reporter",
    });
    const problems = await seedDiverseProblems(reporter._id);
    const verifiedSoftware = problems.find((p) => p.title === "AI Traffic Signal Automation");
    const verifiedCyber = problems.find((p) => p.title === "Campus Cybersecurity Phishing Portal");

    const { cookie: stuACookie, user: stuA } = await createStudentWithProfile({
      username: "rec_stu_a",
      email: "rec_stu_a@test.com",
      department: "Computer Engineering",
      skills: [{ name: "JavaScript", level: "advanced" }, { name: "Python", level: "intermediate" }],
      interests: ["automation", "software development"],
    });
    const { cookie: stuBCookie } = await createStudentWithProfile({
      username: "rec_stu_b",
      email: "rec_stu_b@test.com",
      department: "Civil Engineering",
      skills: [{ name: "Surveying", level: "intermediate" }],
      interests: ["water management"],
    });

    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "dummy_test_key";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    recommendations: [
                      {
                        problemId: String(verifiedSoftware._id),
                        relevanceScore: 92,
                        matchType: "technical_fit",
                        explanation: "Strong Python & Node.js automation fit.",
                        matchingSkills: ["Python", "JavaScript"],
                        suggestedSkills: ["OpenCV"],
                      },
                      {
                        problemId: String(verifiedCyber._id),
                        relevanceScore: 84,
                        matchType: "skill_growth",
                        explanation: "Uses your JavaScript skills for campus cybersecurity.",
                        matchingSkills: ["JavaScript"],
                        suggestedSkills: ["Threat Modeling"],
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    }));

    // 1st call -> cache miss (calls Gemini once)
    const first = await request(app)
      .get("/api/v1/students/problems/recommendations?limit=5")
      .set("Cookie", stuACookie);
    expect(first.status).toBe(200);
    expect(first.body.data.meta.cached).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2nd call -> cache hit (no extra Gemini call)
    const second = await request(app)
      .get("/api/v1/students/problems/recommendations?limit=5")
      .set("Cookie", stuACookie);
    expect(second.status).toBe(200);
    expect(second.body.data.meta.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Student A records feedback twice on same problem -> upserts cleanly (no duplicate doc)
    const fb1 = await request(app)
      .post(`/api/v1/students/problems/${verifiedSoftware._id}/recommendation-feedback`)
      .set("Cookie", stuACookie)
      .send({ feedback: "interested" });
    expect(fb1.status).toBe(200);

    const fb2 = await request(app)
      .post(`/api/v1/students/problems/${verifiedSoftware._id}/recommendation-feedback`)
      .set("Cookie", stuACookie)
      .send({ feedback: "not_interested" });
    expect(fb2.status).toBe(200);

    const fbCount = await RecommendationFeedback.countDocuments({
      user: stuA._id,
      problem: verifiedSoftware._id,
    });
    expect(fbCount).toBe(1);

    // Student B submits feedback on same problem -> isolated to Student B
    const fbB = await request(app)
      .post(`/api/v1/students/problems/${verifiedSoftware._id}/recommendation-feedback`)
      .set("Cookie", stuBCookie)
      .send({ feedback: "interested" });
    expect(fbB.status).toBe(200);
    const fbADoc = await RecommendationFeedback.findOne({
      user: stuA._id,
      problem: verifiedSoftware._id,
    }).lean();
    expect(fbADoc.feedback).toBe("not_interested");

    // Feedback invalidated cache -> next call misses cache
    const afterFb = await request(app)
      .get("/api/v1/students/problems/recommendations?limit=5")
      .set("Cookie", stuACookie);
    expect(afterFb.status).toBe(200);
    expect(afterFb.body.data.meta.cached).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Student A adopts verifiedSoftware -> excluded from next recommendations
    const adoptRes = await request(app)
      .post(`/api/v1/students/problems/${verifiedSoftware._id}/adopt`)
      .set("Cookie", stuACookie);
    expect(adoptRes.status).toBe(200);

    const afterAdopt = await request(app)
      .get("/api/v1/students/problems/recommendations?limit=5")
      .set("Cookie", stuACookie);
    expect(afterAdopt.status).toBe(200);
    const ids = afterAdopt.body.data.recommendations.map((r) => r.problemId);
    expect(ids).not.toContain(String(verifiedSoftware._id));
    expect(ids).toContain(String(verifiedCyber._id));

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });

  it("executes LIVE Gemini API quality checks across Scenarios A, B, C, and D", async () => {
    if (!process.env.GEMINI_API_KEY?.trim()) {
      console.warn("Skipping live Gemini test: GEMINI_API_KEY not set");
      return;
    }

    const { user: reporter } = await createAndLoginUser({
      username: "rec_live_rep",
      email: "rec_live_rep@test.com",
      fullname: "Live Reporter",
      role: "reporter",
    });
    const seeded = await seedDiverseProblems(reporter._id);
    const validIds = new Set(
      seeded
        .filter((p) => p.verificationStatus === "verified" && !p.isAdopted && !p.isDeleted)
        .map((p) => String(p._id))
    );

    const scenarios = [
      {
        name: "Scenario A (Computer Engineering)",
        profile: {
          username: "live_cs",
          email: "live_cs@test.com",
          department: "Computer Engineering",
          skills: [
            { name: "JavaScript", level: "advanced" },
            { name: "Python", level: "advanced" },
            { name: "React", level: "intermediate" },
            { name: "Node.js", level: "intermediate" },
          ],
          interests: ["AI", "automation", "software development"],
        },
        expectedCategories: ["transportation", "technology", "agriculture"],
      },
      {
        name: "Scenario B (Civil Engineering)",
        profile: {
          username: "live_civil",
          email: "live_civil@test.com",
          department: "Civil Engineering",
          skills: [
            { name: "Structural Design", level: "advanced" },
            { name: "Surveying", level: "intermediate" },
            { name: "Construction", level: "intermediate" },
          ],
          interests: ["water management", "sustainable infrastructure"],
        },
        expectedCategories: ["water", "infrastructure"],
      },
      {
        name: "Scenario C (Mechanical Engineering)",
        profile: {
          username: "live_mech",
          email: "live_mech@test.com",
          department: "Mechanical Engineering",
          skills: [
            { name: "CAD", level: "advanced" },
            { name: "Manufacturing", level: "intermediate" },
            { name: "Mechanical Design", level: "intermediate" },
          ],
          interests: ["renewable energy", "robotics"],
        },
        expectedCategories: ["energy"],
      },
      {
        name: "Scenario D (Interdisciplinary CS + Sustainability)",
        profile: {
          username: "live_inter",
          email: "live_inter@test.com",
          department: "Computer Engineering",
          skills: [
            { name: "Python", level: "advanced" },
            { name: "Data Analysis", level: "intermediate" },
          ],
          interests: ["agriculture", "environmental sustainability"],
          researchInterests: ["precision agriculture"],
        },
        expectedCategories: ["agriculture", "water"],
      },
    ];

    for (const sc of scenarios) {
      const { user } = await createStudentWithProfile(sc.profile);
      const result = await getRecommendationsForStudent(user._id, { limit: 3 });

      expect(result.meta.aiStatus).toBe("ok");
      expect(result.meta.isFallback).toBe(false);
      expect(result.recommendations.length).toBeGreaterThan(0);
      expect(result.recommendations.length).toBeLessThanOrEqual(3);

      const seen = new Set();
      for (const rec of result.recommendations) {
        expect(validIds.has(rec.problemId)).toBe(true);
        expect(seen.has(rec.problemId)).toBe(false);
        seen.add(rec.problemId);
        expect(rec.relevanceScore).toBeGreaterThanOrEqual(0);
        expect(rec.relevanceScore).toBeLessThanOrEqual(100);
        expect(typeof rec.explanation).toBe("string");
        expect(rec.explanation.length).toBeGreaterThan(15);
      }

      const topCategory = result.recommendations[0].category;
      expect(sc.expectedCategories).toContain(topCategory);
      console.log(
        `[${sc.name}] Top match: "${result.recommendations[0].title}" (${topCategory}, ${result.recommendations[0].relevanceScore}%)`
      );
    }
  });
});
