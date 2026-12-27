import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Profile } from "../src/models/profile.models.js";
import { StudentProfile } from "../src/models/student-profile.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import { FEASIBILITY_WEIGHTS, MATCH_WEIGHTS } from "../src/config/team-feasibility.config.js";
import { computeTeamSkillCoverage, scoreCandidateMatch } from "../src/utils/team-feasibility.service.js";

async function createAndLoginUser({ username, email, fullname, role = "student" }) {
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

async function attachStudentCapabilities(userId, cap) {
  const sp = await StudentProfile.create(cap);
  await Profile.create({
    user: userId,
    phone: "9999999999",
    roleProfile: sp._id,
    roleProfileModel: "StudentProfile",
  });
  return sp;
}

describe("Stage 8: Intelligent Team Formation & Project Feasibility Assessment", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("uses weights summing to 1 and ranks complementary skills above redundant skills", () => {
    const mSum = Object.values(MATCH_WEIGHTS).reduce((a, b) => a + b, 0);
    const fSum = Object.values(FEASIBILITY_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(mSum).toBeCloseTo(1, 5);
    expect(fSum).toBeCloseTo(1, 5);

    const requiredSkills = [
      { name: "Node.js", minLevel: "intermediate", importance: "important" },
      { name: "IoT", minLevel: "intermediate", importance: "critical" },
    ];
    const teamCov = computeTeamSkillCoverage(requiredSkills, [
      { skills: [{ name: "Node.js", level: "advanced" }] },
    ]);
    expect(teamCov.criticalMissing).toContain("IoT");
    expect(teamCov.weightedCoveragePercent).toBe(40);

    const iotMatch = scoreCandidateMatch({
      candidate: { userId: "c1", fullname: "IoT Dev", skills: [{ name: "IoT", level: "advanced" }], availabilityStatus: "available" },
      requirements: { requiredSkills },
      problem: { category: "water" },
      existingTeamCoverage: teamCov,
    });
    const nodeMatch = scoreCandidateMatch({
      candidate: { userId: "c2", fullname: "Node Dev", skills: [{ name: "Node.js", level: "advanced" }], availabilityStatus: "available" },
      requirements: { requiredSkills },
      problem: { category: "water" },
      existingTeamCoverage: teamCov,
    });
    expect(iotMatch.uniqueContribution).toContain("IoT");
    expect(iotMatch.matchScore).toBeGreaterThan(nodeMatch.matchScore);
  });

  it("completes full Stage 8 lifecycle: requirements, AI extraction cache, candidates, proposal compare, feasibility, faculty review, risk -> Stage 7 task", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-s8-key";

    const { user: reporter } = await createAndLoginUser({
      username: "s8_rep",
      email: "s8_rep@test.com",
      fullname: "S8 Reporter",
      role: "reporter",
    });
    const { user: leader, cookie: leaderCookie } = await createAndLoginUser({
      username: "s8_lead",
      email: "s8_lead@test.com",
      fullname: "S8 Leader",
    });
    const { user: cand1 } = await createAndLoginUser({
      username: "s8_cand1",
      email: "s8_cand1@test.com",
      fullname: "IoT Specialist",
    });
    const { user: cand2 } = await createAndLoginUser({
      username: "s8_cand2",
      email: "s8_cand2@test.com",
      fullname: "Backend Dev",
    });
    const { cookie: facCookie } = await createAndLoginUser({
      username: "s8_fac",
      email: "s8_fac@test.com",
      fullname: "Faculty Mentor",
      role: "faculty",
    });

    await attachStudentCapabilities(leader._id, {
      department: "IT",
      skills: [{ name: "Node.js", level: "advanced" }],
      researchInterests: ["water"],
      availabilityStatus: "available",
    });
    await attachStudentCapabilities(cand1._id, {
      department: "ECE",
      skills: [{ name: "IoT", level: "advanced" }, { name: "ESP32", level: "intermediate" }],
      researchInterests: ["water", "sensors"],
      availabilityStatus: "available",
    });
    await attachStudentCapabilities(cand2._id, {
      department: "CS",
      skills: [{ name: "Node.js", level: "intermediate" }],
      availabilityStatus: "limited",
    });

    const problem = await Problem.create({
      title: "Smart Water Leakage Detection",
      description: ["Detect urban pipeline leaks using flow sensors and backend analytics."],
      category: "water",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      technologies: ["ESP32", "Node.js"],
      skills: ["IoT", "Node.js"],
      problemPhoto: "https://example.com/leak.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const team = await Team.create({
      name: "Leak Fighters",
      leader: leader._id,
      teamMembers: [leader._id],
      maxMembers: 5,
    });

    const project = await Project.create({
      projectName: "LeakSense",
      projectDescription: "Low-cost water leak detector",
      objective: "Cut pipe water loss",
      expectedSolution: "Sensor + alert dashboard",
      technologies: ["ESP32", "Node.js"],
      estimatedDuration: 12,
      problem: problem._id,
      team: team._id,
      createdBy: leader._id,
      status: "planning",
    });

    // 1. Mock AI requirement extraction (verify caching on 2nd call)
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    requiredSkills: [
                      { name: "IoT", minLevel: "intermediate", importance: "critical" },
                      { name: "Node.js", minLevel: "intermediate", importance: "important" },
                    ],
                    domainKnowledge: ["water management"],
                    toolsAndTechnologies: ["ESP32", "Node.js"],
                    requiredEquipment: ["Flow sensors"],
                    requiredDatasets: [],
                    expectedDeliverables: ["Working prototype"],
                    complexity: "medium_high",
                    estimatedDurationWeeks: 12,
                    externalDependencies: [],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 70, totalTokenCount: 160 },
      }),
    });
    global.fetch = fetchMock;

    const ex1 = await request(app)
      .post(`/api/v1/team-feasibility/problems/${problem._id}/requirements/extract`)
      .set("Cookie", leaderCookie);
    expect(ex1.status).toBe(200);
    expect(ex1.body.data.cached).toBe(false);
    expect(ex1.body.data.requirements.reviewStatus).toBe("ai_suggested");

    const ex2 = await request(app)
      .post(`/api/v1/team-feasibility/problems/${problem._id}/requirements/extract`)
      .set("Cookie", leaderCookie);
    expect(ex2.status).toBe(200);
    expect(ex2.body.data.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Candidate recommendations: IoT Specialist fills critical gap -> ranked #1
    const candRes = await request(app)
      .get(`/api/v1/team-feasibility/problems/${problem._id}/candidates?teamId=${team._id}`)
      .set("Cookie", leaderCookie);
    expect(candRes.status).toBe(200);
    expect(candRes.body.data.candidates[0].userId).toBe(String(cand1._id));
    expect(candRes.body.data.candidates[0].uniqueContribution).toContain("IoT");

    // 3. Create & compare two team proposals
    const pA = await request(app)
      .post("/api/v1/team-feasibility/proposals")
      .set("Cookie", leaderCookie)
      .send({ problemId: problem._id, name: "Config A (with IoT)", candidateUsers: [leader._id, cand1._id] });
    const pB = await request(app)
      .post("/api/v1/team-feasibility/proposals")
      .set("Cookie", leaderCookie)
      .send({ problemId: problem._id, name: "Config B (Node only)", candidateUsers: [leader._id, cand2._id] });
    expect(pA.status).toBe(201);
    expect(pB.status).toBe(201);

    const cmpRes = await request(app)
      .post("/api/v1/team-feasibility/proposals/compare")
      .set("Cookie", leaderCookie)
      .send({ proposalIds: [pA.body.data._id, pB.body.data._id] });
    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.data.proposals).toHaveLength(2);

    // 4. Feasibility assessment + faculty review (original assessment preserved)
    const assessRes = await request(app)
      .post(`/api/v1/team-feasibility/projects/${project._id}/assess`)
      .set("Cookie", leaderCookie)
      .send({
        financialInputs: { estimatedCost: 5000, availableBudget: 4000 },
        resourceAvailabilityConfirmed: false,
      });
    expect(assessRes.status).toBe(201);
    const originalScore = assessRes.body.data.overallScore;
    expect(assessRes.body.data.criticalBlockers.length).toBeGreaterThan(0);

    const revRes = await request(app)
      .post(`/api/v1/team-feasibility/assessments/${assessRes.body.data._id}/review`)
      .set("Cookie", facCookie)
      .send({
        decision: "revision_requested",
        technicalObservations: "Add an IoT specialist before ordering sensors.",
      });
    expect(revRes.status).toBe(200);
    expect(revRes.body.data.overallScore).toBe(originalScore);
    expect(revRes.body.data.facultyReviews).toHaveLength(1);

    // 5. Risk creation & conversion into Stage 7 workspace task
    const riskRes = await request(app)
      .post(`/api/v1/team-feasibility/projects/${project._id}/risks`)
      .set("Cookie", leaderCookie)
      .send({
        title: "Flow sensor shipping delay",
        category: "resource",
        probability: "high",
        impact: "high",
        suggestedMitigation: "Order backup ultrasonic sensor locally.",
      });
    expect(riskRes.status).toBe(201);
    expect(riskRes.body.data.riskLevel).toBe("critical");

    const convRes = await request(app)
      .post(`/api/v1/team-feasibility/risks/${riskRes.body.data._id}/convert-to-task`)
      .set("Cookie", leaderCookie);
    expect(convRes.status).toBe(201);
    expect(convRes.body.data.task.priority).toBe("critical");
    expect(convRes.body.data.risk.reviewStatus).toBe("mitigating");

    process.env.GEMINI_API_KEY = savedKey;
  });
});
