import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Profile } from "../src/models/profile.models.js";
import { StudentProfile } from "../src/models/student-profile.models.js";
import { Team } from "../src/models/team-models.js";
import { Project } from "../src/models/project.models.js";
import { Problem } from "../src/models/problem.models.js";
import { ProblemEmbedding } from "../src/models/problem-embedding.models.js";
import { ROLE_PROFILE_MODEL } from "../src/models/role-profile.models.js";
import { computeSkillCompatibility } from "../src/utils/skill-compatibility.service.js";
import { evaluateRankingMetrics } from "../src/utils/recommendation-evaluation.service.js";
import { invalidateRecommendationCache } from "../src/utils/recommendation.service.js";

async function createAndLoginUser({ username, email, fullname, role }) {
  const user = await User.create({
    username,
    email,
    fullname,
    password: "password123",
    role,
  });
  const loginRes = await request(app)
    .post("/api/v1/users/login")
    .send({ email, password: "password123" });
  return { user, cookie: loginRes.headers["set-cookie"] };
}

describe("Stage 3: Intelligent and Explainable AI Recommendation Engine", () => {
  beforeEach(() => {
    invalidateRecommendationCache();
  });

  it("normalizes skill aliases accurately and keeps Java distinct from JavaScript", () => {
    const res = computeSkillCompatibility({
      studentSkills: [
        { name: "React", level: "advanced" },
        { name: "Node", level: "intermediate" },
        { name: "Mongo", level: "intermediate" },
      ],
      requiredSkills: ["React.js", "Node.js", "MongoDB", "Docker", "Kubernetes"],
    });

    expect(res.matchedSkills).toEqual(
      expect.arrayContaining(["React.js", "Node.js", "MongoDB"])
    );
    expect(res.missingRequiredSkills).toEqual(
      expect.arrayContaining(["Docker", "Kubernetes"])
    );
    expect(res.skillCoveragePercent).toBe(60);
    expect(res.learningPriorities[0].priority).toBe("required");

    // Java must NOT match JavaScript
    const javaVsJs = computeSkillCompatibility({
      studentSkills: [{ name: "Java", level: "advanced" }],
      requiredSkills: ["JavaScript"],
    });
    expect(javaVsJs.matchedSkills).toEqual([]);
    expect(javaVsJs.relatedMatchedSkills).toEqual([]);
    expect(javaVsJs.missingRequiredSkills).toEqual(["JavaScript"]);
  });

  it("computes multi-factor explainable recommendations, handles cold-start, feedback, and skill-gap APIs", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "s3_rep",
      email: "s3_rep@test.com",
      fullname: "S3 Reporter",
      role: "reporter",
    });
    const { user: stu, cookie: stuCookie } = await createAndLoginUser({
      username: "s3_stu",
      email: "s3_stu@test.com",
      fullname: "S3 Student",
      role: "student",
    });
    const { user: coldStu, cookie: coldCookie } = await createAndLoginUser({
      username: "s3_cold",
      email: "s3_cold@test.com",
      fullname: "Cold Student",
      role: "student",
    });

    const sp = await StudentProfile.create({
      college: "Tech Institute",
      department: "Computer Engineering",
      degree: "B.Tech",
      currentYear: 3,
      skills: [
        { name: "Python", level: "advanced" },
        { name: "React", level: "intermediate" },
        { name: "IoT", level: "intermediate" },
      ],
      researchInterests: ["Computer Vision", "Smart Water Management"],
    });
    await Profile.create({
      user: stu._id,
      phone: "9999999991",
      roleProfile: sp._id,
      roleProfileModel: ROLE_PROFILE_MODEL.student,
      bio: "Working on computer vision and IoT.",
    });

    const team = await Team.create({
      name: "Vision Team",
      leader: stu._id,
      teamMembers: [stu._id],
      maxMembers: 5,
    });

    const pPrev = await Problem.create({
      title: "Old Traffic Monitoring",
      description: ["Traffic monitoring"],
      category: "transportation",
      problemType: "technical",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/old.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
      isAdopted: true,
      adoptedBy: stu._id,
    });

    await Project.create({
      projectName: "Smart Traffic Vision System",
      objective: "Detect congestion using camera feeds",
      expectedSolution: "OpenCV + Python detector",
      technologies: ["Python", "OpenCV", "IoT"],
      problem: pPrev._id,
      team: team._id,
      createdBy: stu._id,
      status: "completed",
    });

    const pWater = await Problem.create({
      title: "Smart Water Pipeline Leak Detection",
      description: ["Use IoT flow sensors and Python analytics to detect city water loss"],
      category: "water",
      departments: ["Civil Engineering", "Computer Engineering"],
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      severity: "moderate",
      urgency: "urgent",
      skills: ["Python", "IoT", "GIS"],
      problemPhoto: "https://example.com/w.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const pMech = await Problem.create({
      title: "Lathe Gearbox Thermal Optimization",
      description: ["Optimize mechanical gearbox cooling"],
      category: "energy",
      departments: ["Mechanical Engineering"],
      problemType: "technical",
      location: { type: "Point", coordinates: [73.9, 18.6] },
      locationType: "campus",
      severity: "high",
      urgency: "low",
      skills: ["CAD", "Thermodynamics"],
      problemPhoto: "https://example.com/m.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    await ProblemEmbedding.create([
      {
        problem: pWater._id,
        embedding: [0.9, 0.8, 0.1, 0],
        dimensions: 4,
        model: "gemini-embedding-001",
        contentHash: "s3h1",
        status: "ready",
      },
      {
        problem: pMech._id,
        embedding: [0.05, 0.05, 0.9, 0.8],
        dimensions: 4,
        model: "gemini-embedding-001",
        contentHash: "s3h2",
        status: "ready",
      },
    ]);

    // 1. Personalized recommendations
    const recRes = await request(app)
      .get("/api/v1/recommendations/problems?limit=5")
      .set("Cookie", stuCookie);
    expect(recRes.status).toBe(200);
    expect(recRes.body.data.recommendationType).toBe("personalized");
    const recs = recRes.body.data.recommendations;
    expect(recs.length).toBe(2);
    expect(recs[0].problemId).toBe(String(pWater._id));
    expect(recs[0].matchScore).toBeGreaterThan(recs[1].matchScore);
    expect(recs[0].matchedSkills).toEqual(expect.arrayContaining(["Python", "IoT"]));
    expect(recs[0].missingSkills).toContain("GIS");
    expect(recs[0].explanations.length).toBeGreaterThan(0);
    expect(recs[0].recommendationVersion).toBe("v3.0");

    // 2. Explanation & Skill Gap endpoints
    const expRes = await request(app)
      .get(`/api/v1/recommendations/problems/${pWater._id}/explanation`)
      .set("Cookie", stuCookie);
    expect(expRes.status).toBe(200);
    expect(expRes.body.data.factorScores.skills).toBeGreaterThan(0);
    expect(expRes.body.data.factorScores.interaction).toBeNull();

    const gapRes = await request(app)
      .get(`/api/v1/recommendations/skill-gaps/${pWater._id}`)
      .set("Cookie", stuCookie);
    expect(gapRes.status).toBe(200);
    expect(gapRes.body.data.matchedSkills).toEqual(expect.arrayContaining(["Python", "IoT"]));
    expect(gapRes.body.data.missingRequiredSkills).toContain("GIS");

    // 3. Feedback & Refresh endpoints
    const fbRes = await request(app)
      .post("/api/v1/recommendations/feedback")
      .set("Cookie", stuCookie)
      .send({ problemId: String(pWater._id), feedback: "interested" });
    expect(fbRes.status).toBe(200);
    expect(fbRes.body.data.feedback).toBe("interested");

    const refRes = await request(app)
      .post("/api/v1/recommendations/refresh")
      .set("Cookie", stuCookie)
      .send({ limit: 5 });
    expect(refRes.status).toBe(200);
    expect(refRes.body.data.recommendations[0].userFeedback).toBe("interested");

    // 4. Cold-start Scenario D (student with no profile gets general verified problems)
    const coldRes = await request(app)
      .get("/api/v1/recommendations/problems?limit=5")
      .set("Cookie", coldCookie);
    expect(coldRes.status).toBe(200);
    expect(coldRes.body.data.recommendationType).toBe("general");
    expect(coldRes.body.data.recommendations.length).toBeGreaterThan(0);
    expect(coldRes.body.data.recommendations[0].factorScores.skills).toBeNull();
  });

  it("computes Precision@K, Recall@K, F1@K, NDCG@K and runs admin evaluation comparing baselines vs hybrid", async () => {
    const metrics = evaluateRankingMetrics(["a", "b", "c", "d", "e"], { a: 2, c: 1, z: 1 }, 5);
    expect(metrics.precisionAtK).toBe(0.4);
    expect(metrics.recallAtK).toBeCloseTo(2 / 3, 3);
    expect(metrics.ndcgAtK).toBeGreaterThan(0.5);

    const { user: reporter } = await createAndLoginUser({
      username: "s3_ev_rep",
      email: "s3_ev_rep@test.com",
      fullname: "Eval Reporter",
      role: "reporter",
    });
    const { user: stu } = await createAndLoginUser({
      username: "s3_ev_stu",
      email: "s3_ev_stu@test.com",
      fullname: "Eval Student",
      role: "student",
    });
    const { cookie: adminCookie } = await createAndLoginUser({
      username: "s3_ev_adm",
      email: "s3_ev_adm@test.com",
      fullname: "Eval Admin",
      role: "admin",
    });

    const sp = await StudentProfile.create({
      college: "Tech Institute",
      department: "Computer Engineering",
      degree: "B.Tech",
      skills: [{ name: "Python", level: "advanced" }],
      researchInterests: ["Water Conservation"],
    });
    await Profile.create({
      user: stu._id,
      phone: "9999999992",
      roleProfile: sp._id,
      roleProfileModel: ROLE_PROFILE_MODEL.student,
    });

    const p1 = await Problem.create({
      title: "Water Analytics Platform",
      description: ["Python analytics for water conservation"],
      category: "water",
      departments: ["Computer Engineering"],
      problemType: "technical",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      skills: ["Python"],
      problemPhoto: "https://example.com/e1.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const evalRes = await request(app)
      .post("/api/v1/admin/recommendations/evaluate")
      .set("Cookie", adminCookie)
      .send({
        experiment: "no_projects",
        kValues: [5],
        dataset: [
          {
            userId: String(stu._id),
            relevanceLabels: { [String(p1._id)]: 2 },
          },
        ],
      });

    expect(evalRes.status).toBe(200);
    expect(evalRes.body.data.experiment).toBe("no_projects");
    expect(evalRes.body.data.weights.previousProjects).toBe(0);
    expect(evalRes.body.data.results.proposed_hybrid.metricsByK["@5"].precision).toBe(1);
    expect(evalRes.body.data.results.baseline_department).toBeDefined();
    expect(evalRes.body.data.results.baseline_skill_keyword).toBeDefined();
    expect(evalRes.body.data.results.baseline_semantic).toBeDefined();
  });
});
