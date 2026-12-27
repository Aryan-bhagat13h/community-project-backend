import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import {
  computeBinaryConfusionMatrix,
  computeDescriptiveStats,
  computePairedComparison,
  ndcgAtK,
  precisionAtK,
  recallAtK,
  reciprocalRank,
} from "../src/utils/research-stats.service.js";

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

describe("Stage 10: Scientific Research Evaluation & IEEE Publication Support", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("computes deterministic IR metrics, confusion matrix, and paired stats against known references", () => {
    const rel = new Set(["a", "b"]);
    const pred = ["a", "x", "b", "y", "z"];
    expect(precisionAtK(pred, rel, 5)).toBeCloseTo(0.4, 4);
    expect(recallAtK(pred, rel, 5)).toBeCloseTo(1.0, 4);
    expect(reciprocalRank(pred, rel)).toBeCloseTo(1.0, 4);
    expect(ndcgAtK(pred, rel, 5)).toBeGreaterThan(0.9);

    const cm = computeBinaryConfusionMatrix([
      { actual: true, predicted: true },
      { actual: false, predicted: true },
      { actual: false, predicted: false },
      { actual: true, predicted: false },
    ]);
    expect(cm.tp).toBe(1);
    expect(cm.fp).toBe(1);
    expect(cm.tn).toBe(1);
    expect(cm.fn).toBe(1);
    expect(cm.f1).toBeCloseTo(0.5, 4);

    const desc = computeDescriptiveStats([10, 20, 30, 40, 50]);
    expect(desc.mean).toBe(30);
    expect(desc.median).toBe(30);

    const paired = computePairedComparison([1, 2, 3, 4], [2, 4, 5, 7]);
    expect(paired.valid).toBe(true);
    expect(paired.meanDifference).toBe(2);
    expect(paired.effectSizeCohensDz).toBeGreaterThan(0);
  });

  it("enforces RBAC, sanitizes exports, runs benchmarks, blocks duplicates, exports manifests, generates IEEE LaTeX, and caches AI interpretation", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-s10-key";

    const { cookie: stuCookie } = await createAndLoginUser({
      username: "s10_stu",
      email: "s10_stu@test.com",
      fullname: "Ordinary Student",
      role: "student",
    });
    const { cookie: facCookie } = await createAndLoginUser({
      username: "s10_fac",
      email: "s10_fac@test.com",
      fullname: "Research Lead",
      role: "faculty",
    });

    // 1. RBAC: student cannot access research management endpoints
    const denyRes = await request(app)
      .get("/api/v1/research/studies")
      .set("Cookie", stuCookie);
    expect(denyRes.status).toBe(403);

    // 2. Create research study
    const studyRes = await request(app)
      .post("/api/v1/research/studies")
      .set("Cookie", facCookie)
      .send({
        title: "SolveSphere Evaluation Study",
        researchQuestions: [
          {
            code: "RQ1",
            question: "Does semantic search outperform keyword matching?",
            primaryMetric: "nDCG@5",
          },
        ],
      });
    expect(studyRes.status).toBe(201);
    const studyId = studyRes.body.data._id;

    // 3. Import dataset with PII -> verify PII stripped on import & export
    const dsRes = await request(app)
      .post("/api/v1/research/datasets")
      .set("Cookie", facCookie)
      .send({
        name: "Synthetic Retrieval Set",
        datasetType: "synthetic",
        records: [
          { id: "p1", category: "water", title: "Leakage", email: "secret@example.com", phone: "12345" },
          { id: "p2", category: "water", title: "Filtration" },
          { id: "p2", category: "water", title: "Filtration" },
        ],
      });
    expect(dsRes.status).toBe(201);
    expect(dsRes.body.data.qualityReport.duplicateRecords).toBe(1);
    const dsId = dsRes.body.data._id;

    const expRes = await request(app)
      .get(`/api/v1/research/datasets/${dsId}/export`)
      .set("Cookie", facCookie);
    expect(expRes.status).toBe(200);
    expect(expRes.body.data.records[0].email).toBeUndefined();
    expect(expRes.body.data.records[0].phone).toBeUndefined();

    // 4. Run retrieval benchmark + block duplicate run (409)
    const runPayload = {
      studyId,
      datasetId: dsId,
      researchQuestionCode: "RQ1",
      algorithmName: "SemanticEmbedding",
      benchmarkType: "semantic_retrieval",
      configuration: { k: 3 },
      payload: {
        queries: [{ predictedIds: ["p1", "p2", "p3"], relevantIds: ["p1", "p3"] }],
      },
    };
    const run1 = await request(app)
      .post("/api/v1/research/benchmarks/run")
      .set("Cookie", facCookie)
      .send(runPayload);
    expect(run1.status).toBe(201);
    expect(run1.body.data.run.metrics.ndcgAtK).toBeGreaterThan(0.8);
    expect(run1.body.data.manifest.manifestHash).toHaveLength(64);
    const runId = run1.body.data.run._id;

    const dupRun = await request(app)
      .post("/api/v1/research/benchmarks/run")
      .set("Cookie", facCookie)
      .send(runPayload);
    expect(dupRun.status).toBe(409);

    // 5. Reproducibility manifest
    const manRes = await request(app)
      .get(`/api/v1/research/runs/${runId}/manifest`)
      .set("Cookie", facCookie);
    expect(manRes.status).toBe(200);
    expect(manRes.body.data.manifestHash).toBe(run1.body.data.manifest.manifestHash);

    // 6. Deterministic statistical analysis endpoint
    const statRes = await request(app)
      .post("/api/v1/research/statistics/analyze")
      .set("Cookie", facCookie)
      .send({ baselineValues: [0.4, 0.5, 0.6], proposedValues: [0.7, 0.8, 0.9] });
    expect(statRes.status).toBe(200);
    expect(statRes.body.data.pairedComparison.meanDifference).toBeCloseTo(0.3, 4);

    // 7. AI cost endpoint (from Stage 1 AIUsageLog)
    const costRes = await request(app)
      .get("/api/v1/research/ai-cost")
      .set("Cookie", facCookie);
    expect(costRes.status).toBe(200);
    expect(costRes.body.data.totals).toBeDefined();

    // 8. Generate IEEE LaTeX manuscript draft
    const repRes = await request(app)
      .post(`/api/v1/research/studies/${studyId}/reports`)
      .set("Cookie", facCookie)
      .send({ reportType: "ieee_manuscript_draft", references: [] });
    expect(repRes.status).toBe(201);
    expect(repRes.body.data.latexContent).toContain("\\documentclass[conference]{IEEEtran}");
    expect(repRes.body.data.incompleteSections.length).toBeGreaterThan(0);

    // 9. Cached AI research interpretation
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
                    summary: "Single synthetic query run recorded; larger annotated set needed.",
                    observedDifferences: ["nDCG@3 computed from 1 query"],
                    limitations: ["Synthetic test fixture only"],
                    suggestedNextExperiments: ["Run paired benchmark on 50+ annotated queries"],
                    abstractDraft: "Preliminary evaluation draft.",
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 80, candidatesTokenCount: 60, totalTokenCount: 140 },
      }),
    });
    global.fetch = fetchMock;

    const ai1 = await request(app)
      .post(`/api/v1/research/studies/${studyId}/interpret-ai`)
      .set("Cookie", facCookie);
    expect(ai1.status).toBe(200);
    expect(ai1.body.data.cached).toBe(false);

    const ai2 = await request(app)
      .post(`/api/v1/research/studies/${studyId}/interpret-ai`)
      .set("Cookie", facCookie);
    expect(ai2.status).toBe(200);
    expect(ai2.body.data.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    process.env.GEMINI_API_KEY = savedKey;
  });
});
