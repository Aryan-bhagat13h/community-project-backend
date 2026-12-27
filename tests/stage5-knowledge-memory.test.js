import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import { SolutionAttempt } from "../src/models/solution-attempt.models.js";
import { KnowledgeNode } from "../src/models/knowledge-node.models.js";
import {
  computeEvidenceQuality,
  invalidateKnowledgeMemoryCache,
} from "../src/utils/knowledge-memory.service.js";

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

describe("Stage 5: Failure-Aware Knowledge Memory & Experimental Learning System", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    invalidateKnowledgeMemoryCache();
    global.fetch = originalFetch;
  });

  it("computes evidence quality independently from outcomeStatus", () => {
    expect(
      computeEvidenceQuality({
        outcomeStatus: "failed",
        reviewStatus: "reviewed",
        evidenceReferences: [{ title: "Test log", url: "https://example.com/log" }],
      })
    ).toBe("reviewed");

    expect(
      computeEvidenceQuality({
        outcomeStatus: "successful",
        reviewStatus: "draft",
      })
    ).toBe("insufficient_evidence");

    expect(
      computeEvidenceQuality({
        outcomeStatus: "successful",
        independentlyReproduced: true,
      })
    ).toBe("independently_reproduced");
  });

  it("completes attempt lifecycle, versioning, faculty review, privacy enforcement, insights, comparison, lessons, AI analysis, and evaluation", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-km-key";

    const { user: reporter } = await createAndLoginUser({
      username: "km_rep",
      email: "km_rep@test.com",
      fullname: "KM Reporter",
      role: "reporter",
    });
    const { user: stuA, cookie: cookieA } = await createAndLoginUser({
      username: "km_stua",
      email: "km_stua@test.com",
      fullname: "KM Student A",
      role: "student",
    });
    const { cookie: cookieB } = await createAndLoginUser({
      username: "km_stub",
      email: "km_stub@test.com",
      fullname: "KM Student B",
      role: "student",
    });
    const { cookie: facCookie } = await createAndLoginUser({
      username: "km_fac",
      email: "km_fac@test.com",
      fullname: "KM Faculty",
      role: "faculty",
    });
    const { cookie: adminCookie } = await createAndLoginUser({
      username: "km_adm",
      email: "km_adm@test.com",
      fullname: "KM Admin",
      role: "admin",
    });

    const teamA = await Team.create({
      name: "Aqua Team",
      leader: stuA._id,
      teamMembers: [stuA._id],
      maxMembers: 5,
    });
    const problem = await Problem.create({
      title: "Smart Water Leakage Detection",
      description: ["Detect underground leaks reliably"],
      category: "water",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      technologies: ["Acoustic Sensor", "ESP32"],
      skills: ["IoT"],
      problemPhoto: "https://example.com/km.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });
    const projectA = await Project.create({
      projectName: "Aqua Acoustic Rig",
      objective: "Evaluate acoustic leak sensors",
      expectedSolution: "Low-cost detector",
      technologies: ["ESP32", "Acoustic Sensor"],
      problem: problem._id,
      team: teamA._id,
      createdBy: stuA._id,
    });

    // 1. Create a private failed attempt -> Student B MUST be blocked
    const privRes = await request(app)
      .post("/api/v1/knowledge-memory/attempts")
      .set("Cookie", cookieA)
      .send({
        projectId: String(projectA._id),
        attemptTitle: "Confidential Sensor Rig",
        approachDescription: "Private acoustic test",
        outcomeStatus: "failed",
        visibility: "private",
      });
    expect(privRes.status).toBe(201);
    const privId = privRes.body.data._id;

    const blockedRes = await request(app)
      .get(`/api/v1/knowledge-memory/attempts/${privId}`)
      .set("Cookie", cookieB);
    expect(blockedRes.status).toBe(403);

    // 2. Create a public failed attempt with evidence & conditions
    const createRes = await request(app)
      .post("/api/v1/knowledge-memory/attempts")
      .set("Cookie", cookieA)
      .send({
        projectId: String(projectA._id),
        attemptTitle: "Low-cost acoustic sensor test",
        approachDescription: "Single low-cost piezo acoustic sensor attached to PVC pipe.",
        methodology: "Continuous FFT amplitude monitoring",
        technologiesUsed: ["Acoustic Sensor", "ESP32", "Python"],
        experimentalConditions: { environment: "High ambient urban noise, outdoor test rig" },
        expectedOutcome: "Detect 1 L/min leaks reliably",
        actualOutcome: "Ambient traffic noise caused false positives",
        outcomeStatus: "failed",
        failureReasons: [
          {
            category: "environmental_limitation",
            description: "Environmental noise produced unreliable measurements.",
            observedCondition: "High ambient noise",
            supportingEvidence: "FFT SNR dropped below 3dB",
            impactLevel: "high",
          },
        ],
        limitations: ["Unreliable in high-noise environments"],
        lessonsLearned: ["Evaluate noise filtering before deploying acoustic sensors"],
        evidenceReferences: [
          { title: "FFT Log", url: "https://example.com/fft.pdf", type: "measurement" },
        ],
        visibility: "public",
      });
    expect(createRes.status).toBe(201);
    const attemptId = createRes.body.data._id;
    expect(createRes.body.data.evidenceQuality).toBe("evidence_attached");
    expect(createRes.body.data.version).toBe(1);

    // 3. Update creates version history
    const updRes = await request(app)
      .patch(`/api/v1/knowledge-memory/attempts/${attemptId}`)
      .set("Cookie", cookieA)
      .send({
        limitations: ["Unreliable in high-noise environments", "Limited to PVC pipes"],
        changeReason: "Added pipe material constraint",
      });
    expect(updRes.status).toBe(200);
    expect(updRes.body.data.version).toBe(2);
    expect(updRes.body.data.versionHistory).toHaveLength(1);

    // 4. Submit & Faculty Review (outcome remains 'failed')
    const subRes = await request(app)
      .post(`/api/v1/knowledge-memory/attempts/${attemptId}/submit`)
      .set("Cookie", cookieA);
    expect(subRes.status).toBe(200);
    expect(subRes.body.data.reviewStatus).toBe("submitted");

    const revRes = await request(app)
      .patch(`/api/v1/knowledge-memory/attempts/${attemptId}/review`)
      .set("Cookie", facCookie)
      .send({
        decision: "reviewed",
        reviewComments: "Well-documented environmental limitation.",
      });
    expect(revRes.status).toBe(200);
    expect(revRes.body.data.reviewStatus).toBe("reviewed");
    expect(revRes.body.data.outcomeStatus).toBe("failed");
    expect(revRes.body.data.evidenceQuality).toBe("reviewed");

    // 5. Verify public attempt synced into Knowledge Graph (private excluded)
    const graphNodes = await KnowledgeNode.find({ nodeType: "solution_attempt" }).lean();
    expect(graphNodes.some((n) => String(n.entityId) === String(attemptId))).toBe(true);
    expect(graphNodes.some((n) => String(n.entityId) === String(privId))).toBe(false);

    // 6. Optional AI analysis (hypotheses strictly marked unverified)
    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    observedFindings: [{ finding: "SNR dropped below 3dB under traffic noise." }],
                    suggestedFailureCategories: ["environmental_limitation"],
                    hypotheses: [{ description: "Low-frequency traffic vibration masks leak signal.", status: "unverified" }],
                    lessons: ["Measure baseline noise before selecting sensor."],
                    suggestedImprovements: ["Pair acoustic sensor with pressure transducer."],
                    missingInformation: ["Exact ambient dB reading"],
                  }),
                },
              ],
            },
          },
        ],
      }),
    }));

    const aiRes = await request(app)
      .post(`/api/v1/knowledge-memory/attempts/${attemptId}/analyze`)
      .set("Cookie", cookieA);
    expect(aiRes.status).toBe(200);
    expect(aiRes.body.data.available).toBe(true);
    expect(aiRes.body.data.aiAnalysis.hypotheses[0].status).toBe("unverified");

    // 7. Contextual failure insights & comparison for Student B
    const insRes = await request(app)
      .get(`/api/v1/knowledge-memory/problems/${problem._id}/failure-insights`)
      .set("Cookie", cookieB);
    expect(insRes.status).toBe(200);
    expect(insRes.body.data.warnings.length).toBeGreaterThanOrEqual(1);
    expect(insRes.body.data.disclaimer).toContain("not the probability");

    const cmpRes = await request(app)
      .post(`/api/v1/knowledge-memory/attempts/${attemptId}/compare`)
      .set("Cookie", cookieB)
      .send({
        attemptTitle: "Combined pressure + acoustic sensor",
        technologiesUsed: ["Acoustic Sensor", "Pressure Sensor", "ESP32"],
        experimentalConditions: { environment: "Controlled indoor lab" },
      });
    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.data.comparison.newTechnologies).toContain("pressure sensor");

    // 8. Lesson learned + Knowledge Memory search + Statistics + Evaluation
    const lesRes = await request(app)
      .post("/api/v1/knowledge-memory/lessons")
      .set("Cookie", cookieA)
      .send({
        title: "Acoustic sensors need noise filtering outdoors",
        description: "Single low-cost acoustic sensors lose SNR in high-noise outdoor pipelines.",
        lessonType: "failure_lesson",
        problemId: String(problem._id),
        attemptIds: [attemptId],
        technologies: ["Acoustic Sensor"],
        visibility: "public",
      });
    expect(lesRes.status).toBe(201);

    const searchRes = await request(app)
      .get("/api/v1/knowledge-memory/search?q=acoustic&outcomeStatus=failed")
      .set("Cookie", cookieB);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.attempts.length).toBe(1);

    const statsRes = await request(app)
      .get("/api/v1/knowledge-memory/statistics")
      .set("Cookie", adminCookie);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.data.byOutcome.failed).toBeGreaterThanOrEqual(1);

    const evalRes = await request(app)
      .post("/api/v1/knowledge-memory/evaluate")
      .set("Cookie", adminCookie)
      .send({
        dataset: [
          {
            queryContext: {
              problemId: String(problem._id),
              query: "acoustic sensor",
              technologies: ["Acoustic Sensor"],
            },
            relevantAttemptIds: [attemptId],
          },
        ],
        kValues: [5],
        ablation: "default",
      });
    expect(evalRes.status).toBe(200);
    expect(evalRes.body.data.results.proposed_context_aware).toBeDefined();

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });
});
