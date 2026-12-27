import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import { VALIDATION_WEIGHTS } from "../src/config/validation.config.js";
import {
  computeBaselineComparison,
  computeTrialStatistics,
} from "../src/utils/validation.service.js";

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

describe("Stage 9: Evidence-Based Solution Validation System", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("computes deterministic trial stats and handles zero baselines safely", () => {
    const wSum = Object.values(VALIDATION_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(wSum).toBeCloseTo(1, 5);

    const stats = computeTrialStatistics([10, 12, 11, 10, 50]);
    expect(stats.sampleSize).toBe(5);
    expect(stats.median).toBe(11);
    expect(stats.min).toBe(10);
    expect(stats.max).toBe(50);
    expect(stats.outliers).toContain(50);

    const lower = computeBaselineComparison({
      baselineValue: 100,
      proposedValue: 60,
      direction: "lower_is_better",
    });
    expect(lower.improvementPercent).toBe(40);

    const zeroBase = computeBaselineComparison({
      baselineValue: 0,
      proposedValue: 10,
      direction: "higher_is_better",
    });
    expect(zeroBase.improvementPercent).toBeNull();
    expect(zeroBase.note).toMatch(/zero/i);

    const lit = computeBaselineComparison({
      baselineValue: 50,
      proposedValue: 60,
      baselineSource: "published_literature",
    });
    expect(lit.comparabilityWarning).toBeTruthy();
  });

  it("runs full validation lifecycle with mandatory gates, reviewer independence, provenance hash, report, and cached AI analysis", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-s9-key";

    const { user: reporter } = await createAndLoginUser({
      username: "s9_rep",
      email: "s9_rep@test.com",
      fullname: "S9 Reporter",
      role: "reporter",
    });
    const { user: stu, cookie: stuCookie } = await createAndLoginUser({
      username: "s9_stu",
      email: "s9_stu@test.com",
      fullname: "S9 Author",
    });
    const { cookie: facCookie } = await createAndLoginUser({
      username: "s9_fac",
      email: "s9_fac@test.com",
      fullname: "S9 Reviewer",
      role: "faculty",
    });

    const team = await Team.create({
      name: "Validation Lab",
      leader: stu._id,
      teamMembers: [stu._id],
      maxMembers: 4,
    });
    const problem = await Problem.create({
      title: "Rapid Pipeline Leak Detection",
      description: ["Detect leaks in under 5 minutes."],
      category: "water",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      technologies: ["ESP32"],
      skills: ["IoT"],
      problemPhoto: "https://example.com/val.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });
    const project = await Project.create({
      projectName: "PipeGuard v1",
      projectDescription: "Acoustic leak sensor",
      objective: "Sub-5-min detection",
      expectedSolution: "IoT alert node",
      technologies: ["ESP32"],
      estimatedDuration: 12,
      problem: problem._id,
      team: team._id,
      createdBy: stu._id,
      status: "testing",
    });

    // 1. Initialize validation
    const valRes = await request(app)
      .post(`/api/v1/validation/projects/${project._id}`)
      .set("Cookie", stuCookie)
      .send({ solutionVersion: "1.0", successCriteria: ["Detection time < 5 min"] });
    expect(valRes.status).toBe(201);
    const valId = valRes.body.data.validation._id;

    // 2. Define hypothesis
    const hypRes = await request(app)
      .post(`/api/v1/validation/${valId}/hypotheses`)
      .set("Cookie", stuCookie)
      .send({
        title: "Latency reduction",
        statement: "Acoustic sensing detects leaks faster than manual checks.",
        successThreshold: "Latency < 5 minutes",
      });
    expect(hypRes.status).toBe(201);

    // 3. Record experiment with raw trials & baseline metric
    const expRes = await request(app)
      .post(`/api/v1/validation/${valId}/experiments`)
      .set("Cookie", stuCookie)
      .send({
        title: "Simulated Pipe Leak Trials",
        experimentType: "prototype_testing",
        methodology: "Controlled pressure drop across 5 trials.",
        controlledVariables: ["Pipe diameter 50mm", "Pressure 2 bar"],
        environment: "Lab test rig",
        limitations: "Simulated clean water only",
        rawTrials: [3.2, 3.5, 3.1, 3.4, 3.3],
        metrics: [
          {
            name: "Detection Latency",
            unit: "min",
            direction: "lower_is_better",
            baselineValue: 15,
            observedValue: 3.3,
          },
        ],
        status: "completed",
      });
    expect(expRes.status).toBe(201);
    expect(expRes.body.data.trialStatistics.mean).toBe(3.3);
    expect(expRes.body.data.metrics[0].comparisonResult.improvementPercent).toBe(78);
    const expId = expRes.body.data._id;

    // 4. Attach evidence with SHA-256 provenance hash
    const evRes = await request(app)
      .post(`/api/v1/validation/experiments/${expId}/evidence`)
      .set("Cookie", stuCookie)
      .send({
        title: "Trial CSV Logs",
        url: "https://example.org/trials.csv",
        source: "external_link",
      });
    expect(evRes.status).toBe(201);
    expect(evRes.body.data.evidence[0].contentHash).toHaveLength(64);

    // 5. Update traceability, limitations & reproducibility
    const trRes = await request(app)
      .patch(`/api/v1/validation/${valId}/traceability`)
      .set("Cookie", stuCookie)
      .send({
        traceabilityMatrix: [
          {
            requirementName: "Detect leak < 5 min",
            solutionComponent: "ESP32 acoustic detector",
            validationMetric: "Detection Latency",
            status: "supported_by_evidence",
          },
        ],
        limitations: ["Tested on 50mm PVC pipe only"],
        reproducibility: { status: "ready_for_reproduction", commitRef: "abc1234" },
      });
    expect(trRes.status).toBe(200);

    // 6. Cannot mark validated before expert review (mandatory gate)
    const blockedRes = await request(app)
      .patch(`/api/v1/validation/${valId}/status`)
      .set("Cookie", facCookie)
      .send({ status: "validated" });
    expect(blockedRes.status).toBe(400);

    // 7. Author cannot self-review
    const selfRev = await request(app)
      .post(`/api/v1/validation/${valId}/reviews`)
      .set("Cookie", stuCookie)
      .send({ recommendation: "accept" });
    expect(selfRev.status).toBe(403);

    // 8. Independent faculty review completes gates
    const facRev = await request(app)
      .post(`/api/v1/validation/${valId}/reviews`)
      .set("Cookie", facCookie)
      .send({ recommendation: "accept", comments: "Well-evidenced lab results." });
    expect(facRev.status).toBe(201);
    expect(facRev.body.data.assessmentSnapshot.allGatesPassed).toBe(true);
    expect(facRev.body.data.assessmentSnapshot.overallScore).toBeGreaterThan(75);

    // 9. Now faculty can finalize status as validated
    const okStatus = await request(app)
      .patch(`/api/v1/validation/${valId}/status`)
      .set("Cookie", facCookie)
      .send({ status: "validated", note: "Approved for lab context" });
    expect(okStatus.status).toBe(200);
    expect(okStatus.body.data.status).toBe("validated");

    // 10. Structured report generation
    const repRes = await request(app)
      .get(`/api/v1/validation/${valId}/report`)
      .set("Cookie", stuCookie);
    expect(repRes.status).toBe(200);
    expect(repRes.body.data.projectTitle).toBe("PipeGuard v1");
    expect(repRes.body.data.experiments).toHaveLength(1);

    // 11. Cached AI evidence analysis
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
                    summary: "Lab trials show lower latency than manual baseline.",
                    missingDocumentation: ["Field test under varying pipe materials"],
                    methodologicalWeaknesses: ["Small trial count (n=5)"],
                    claimInconsistencies: [],
                    suggestedExperiments: ["Field test on cast-iron pipes"],
                    suggestedMetrics: ["False positive rate"],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 80, totalTokenCount: 180 },
      }),
    });
    global.fetch = fetchMock;

    const ai1 = await request(app)
      .post(`/api/v1/validation/${valId}/analyze-ai`)
      .set("Cookie", stuCookie);
    expect(ai1.status).toBe(200);
    expect(ai1.body.data.cached).toBe(false);

    const ai2 = await request(app)
      .post(`/api/v1/validation/${valId}/analyze-ai`)
      .set("Cookie", stuCookie);
    expect(ai2.status).toBe(200);
    expect(ai2.body.data.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    process.env.GEMINI_API_KEY = savedKey;
  });
});
