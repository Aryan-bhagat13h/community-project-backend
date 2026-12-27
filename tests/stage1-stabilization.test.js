import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import { Notification } from "../src/models/notification.models.js";
import { AIUsageLog } from "../src/models/ai-usage-log.models.js";
import {
  generateGeminiJson,
  estimateGeminiCostUsd,
  getGeminiConfig,
  resetDailyAIUsageCountersForTests,
} from "../src/utils/gemini.service.js";
import {
  isValidLifecycleTransition,
  updateProjectLifecycle,
} from "../src/utils/project-lifecycle.js";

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
  const cookie = loginRes.headers["set-cookie"];
  return { user, cookie };
}

describe("Stage 1: Platform Stabilization & AI Cost Optimization", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetDailyAIUsageCountersForTests();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GEMINI_USER_DAILY_LIMIT;
    delete process.env.GEMINI_MAX_INPUT_CHARS;
  });

  it("uses gemini-2.5-flash-lite by default, tracks usageMetadata & cost, deduplicates in-flight calls, and enforces limits", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-secret-gemini-key";

    const cfg = getGeminiConfig("problem_recommendation");
    expect(cfg.model).toBe("gemini-2.5-flash-lite");

    const cost = estimateGeminiCostUsd("gemini-2.5-flash-lite", {
      inputTokens: 1000,
      outputTokens: 500,
      cachedTokens: 200,
    });
    expect(cost).toBeGreaterThan(0);

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        usageMetadata: {
          promptTokenCount: 120,
          candidatesTokenCount: 45,
          totalTokenCount: 165,
          cachedContentTokenCount: 20,
        },
        candidates: [
          { content: { parts: [{ text: JSON.stringify({ ok: true }) }] } },
        ],
      }),
    });
    global.fetch = fetchMock;

    const { user: adminUser, cookie: adminCookie } = await createAndLoginUser({
      username: "stage1_admin",
      email: "stage1_admin@test.com",
      fullname: "Stage1 Admin",
      role: "admin",
    });

    // Concurrent calls with identical dedupeKey should only invoke fetch once
    const [r1, r2] = await Promise.all([
      generateGeminiJson({
        feature: "problem_recommendation",
        userId: adminUser._id,
        dedupeKey: "same-key-1",
        prompt: "Test prompt",
      }),
      generateGeminiJson({
        feature: "problem_recommendation",
        userId: adminUser._id,
        dedupeKey: "same-key-1",
        prompt: "Test prompt",
      }),
    ]);

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const logs = await AIUsageLog.find({ feature: "problem_recommendation" }).lean();
    expect(logs).toHaveLength(1);
    expect(logs[0].inputTokens).toBe(120);
    expect(logs[0].outputTokens).toBe(45);
    expect(logs[0].cachedTokens).toBe(20);
    expect(logs[0].estimatedCostUsd).toBeGreaterThan(0);

    // Enforce max input size
    process.env.GEMINI_MAX_INPUT_CHARS = "10";
    const oversized = await generateGeminiJson({
      feature: "problem_recommendation",
      userId: adminUser._id,
      prompt: "This prompt is longer than 10 chars",
    });
    expect(oversized.ok).toBe(false);
    expect(oversized.reason).toBe("input_too_large");

    delete process.env.GEMINI_MAX_INPUT_CHARS;

    // Enforce per-user daily limit
    process.env.GEMINI_USER_DAILY_LIMIT = "1";
    const limited = await generateGeminiJson({
      feature: "problem_recommendation",
      userId: adminUser._id,
      prompt: "Second request today",
    });
    expect(limited.ok).toBe(false);
    expect(limited.reason).toBe("user_limit_exceeded");

    // Admin AI usage endpoint
    const statsRes = await request(app)
      .get("/api/v1/admin/ai-usage?days=7")
      .set("Cookie", adminCookie);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.data.activeModel).toBe("gemini-2.5-flash-lite");
    expect(statsRes.body.data.totals.totalRequests).toBeGreaterThanOrEqual(1);

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });

  it("supports multiple independent team solution attempts on the same verified problem", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "s1_rep",
      email: "s1_rep@test.com",
      fullname: "Reporter",
      role: "reporter",
    });
    const { user: stuA, cookie: cookieA } = await createAndLoginUser({
      username: "s1_stuA",
      email: "s1_stuA@test.com",
      fullname: "Student A",
      role: "student",
    });
    const { user: stuB, cookie: cookieB } = await createAndLoginUser({
      username: "s1_stuB",
      email: "s1_stuB@test.com",
      fullname: "Student B",
      role: "student",
    });

    const teamA = await Team.create({ name: "Alpha Team", leader: stuA._id, teamMembers: [stuA._id], maxMembers: 5 });
    const teamB = await Team.create({ name: "Beta Team", leader: stuB._id, teamMembers: [stuB._id], maxMembers: 5 });

    const problem = await Problem.create({
      title: "Canal Sensor Network",
      description: ["Need automated water level monitoring"],
      category: "water",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "rural",
      problemPhoto: "https://example.com/canal.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    // Both students adopt the same verified problem independently
    const adoptA = await request(app)
      .post(`/api/v1/students/problems/${problem._id}/adopt`)
      .set("Cookie", cookieA);
    expect(adoptA.status).toBe(200);

    const adoptB = await request(app)
      .post(`/api/v1/students/problems/${problem._id}/adopt`)
      .set("Cookie", cookieB);
    expect(adoptB.status).toBe(200);

    // Both teams create independent projects for the same problem
    const projA = await request(app)
      .post("/api/v1/students/projects")
      .set("Cookie", cookieA)
      .send({
        teamId: teamA._id.toString(),
        problemId: problem._id.toString(),
        projectName: "Alpha Ultrasonic Node",
        objective: "Monitor canal levels",
        expectedSolution: "Solar LoRa node",
        technologies: ["ESP32", "LoRa"],
      });
    expect(projA.status).toBe(201);

    const projB = await request(app)
      .post("/api/v1/students/projects")
      .set("Cookie", cookieB)
      .send({
        teamId: teamB._id.toString(),
        problemId: problem._id.toString(),
        projectName: "Beta Radar Gauge",
        objective: "High precision gauge",
        expectedSolution: "mmWave sensor",
        technologies: ["STM32", "MQTT"],
      });
    expect(projB.status).toBe(201);

    // Track problem returns both solution attempts
    const trackRes = await request(app)
      .get(`/api/v1/problems/${problem._id}`)
      .set("Cookie", cookieA);
    expect(trackRes.status).toBe(200);
    expect(trackRes.body.data.solutionAttemptsCount).toBe(2);
    expect(trackRes.body.data.solutionAttempts).toHaveLength(2);

    // Team A cancels its project and abandons; Team B's project & adoption remain intact
    await Project.findByIdAndUpdate(projA.body.data._id, { status: "cancelled" });
    const abandonA = await request(app)
      .post(`/api/v1/students/problems/${problem._id}/abandon`)
      .set("Cookie", cookieA);
    expect(abandonA.status).toBe(200);

    const updatedProblem = await Problem.findById(problem._id).lean();
    expect(updatedProblem.isAdopted).toBe(true);
    expect(String(updatedProblem.adoptedBy)).toBe(String(stuB._id));
  });

  it("enforces valid project lifecycle transitions and returns synced unreadCount on notifications", async () => {
    expect(isValidLifecycleTransition("planning", "completed")).toBe(false);
    expect(isValidLifecycleTransition("completed", "planning")).toBe(false);
    expect(isValidLifecycleTransition("testing_approved", "completed")).toBe(true);

    const { user: stu, cookie: stuCookie } = await createAndLoginUser({
      username: "s1_notif",
      email: "s1_notif@test.com",
      fullname: "Notif Student",
      role: "student",
    });

    const team = await Team.create({ name: "Gamma", leader: stu._id, teamMembers: [stu._id], maxMembers: 5 });
    const problem = await Problem.create({
      title: "Streetlight Fault Detection",
      description: ["Broken streetlights go unreported"],
      category: "energy",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/light.jpg",
      reportedBy: stu._id,
      verificationStatus: "verified",
    });
    const project = await Project.create({
      projectName: "Smart Grid Monitor",
      objective: "Detect outages",
      expectedSolution: "Current sensor",
      technologies: ["Node.js"],
      problem: problem._id,
      team: team._id,
      createdBy: stu._id,
    });

    await expect(
      updateProjectLifecycle(project._id, "completed", stu._id, "Invalid jump")
    ).rejects.toThrow(/Invalid project lifecycle transition/);

    const n1 = await Notification.create({
      recipient: stu._id,
      type: "mentorship_accepted",
      title: "One",
      message: "Msg 1",
    });
    const n2 = await Notification.create({
      recipient: stu._id,
      type: "mentorship_accepted",
      title: "Two",
      message: "Msg 2",
    });

    const readOne = await request(app)
      .patch(`/api/v1/notifications/${n1._id}/read`)
      .set("Cookie", stuCookie);
    expect(readOne.status).toBe(200);
    expect(readOne.body.data.unreadCount).toBe(1);

    const readAll = await request(app)
      .patch("/api/v1/notifications/read-all")
      .set("Cookie", stuCookie);
    expect(readAll.status).toBe(200);
    expect(readAll.body.data.unreadCount).toBe(0);

    const delRes = await request(app)
      .delete(`/api/v1/notifications/${n2._id}`)
      .set("Cookie", stuCookie);
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.unreadCount).toBe(0);
  });
});
