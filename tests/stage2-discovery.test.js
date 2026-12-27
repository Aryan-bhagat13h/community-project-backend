import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Problem } from "../src/models/problem.models.js";
import { ProblemEmbedding } from "../src/models/problem-embedding.models.js";
import { ProblemRelationship } from "../src/models/problem-relationship.models.js";
import { resetDailyAIUsageCountersForTests } from "../src/utils/gemini.service.js";
import {
  backfillProblemEmbeddings,
  ensureProblemEmbedding,
  recordDuplicateCandidatesForProblem,
} from "../src/utils/problem-discovery.service.js";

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

function makeVector(seed, dims = 64) {
  return Array.from({ length: dims }, (_, i) => Number((seed[i] ?? 0).toFixed(4)));
}

describe("Stage 2: Intelligent Problem Discovery", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    resetDailyAIUsageCountersForTests();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.GEMINI_EMBEDDING_DIM;
  });

  it("generates embeddings with contentHash deduplication, performs semantic search & keyword fallback, and runs controlled backfill", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-embed-key";
    process.env.GEMINI_EMBEDDING_DIM = "64";

    const { user: reporter } = await createAndLoginUser({
      username: "s2_rep",
      email: "s2_rep@test.com",
      fullname: "Stage2 Reporter",
      role: "reporter",
    });
    const { cookie: studentCookie } = await createAndLoginUser({
      username: "s2_stu",
      email: "s2_stu@test.com",
      fullname: "Stage2 Student",
      role: "student",
    });
    const { cookie: adminCookie } = await createAndLoginUser({
      username: "s2_adm",
      email: "s2_adm@test.com",
      fullname: "Stage2 Admin",
      role: "admin",
    });

    const pWater = await Problem.create({
      title: "Municipal pipeline leakage in urban zones",
      description: ["Underground drinking water loss from damaged city distribution pipes"],
      category: "water",
      problemType: "infrastructure",
      departments: ["Civil Engineering", "Computer Engineering"],
      skills: ["IoT", "Flow Sensors"],
      tags: ["pipeline_monitoring", "smart_water"],
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/water.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const pCrop = await Problem.create({
      title: "Early crop leaf disease identification",
      description: ["Farmers need automated imaging to detect blight early"],
      category: "agriculture",
      problemType: "technical",
      departments: ["Agriculture", "Computer Engineering"],
      skills: ["Machine Learning", "Computer Vision"],
      tags: ["crop_management", "precision_farming"],
      location: { type: "Point", coordinates: [74.0, 18.6] },
      locationType: "rural",
      problemPhoto: "https://example.com/crop.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const fetchMock = vi.fn(async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const txt = String(body?.content?.parts?.[0]?.text || "").toLowerCase();
      const vec = txt.includes("water") || txt.includes("pipeline") || txt.includes("wastage")
        ? makeVector([0.95, 0.9, 0.1, 0.05, 0, 0, 0, 0])
        : makeVector([0.05, 0.05, 0.95, 0.9, 0, 0, 0, 0]);
      return {
        ok: true,
        status: 200,
        json: async () => ({ embedding: { values: vec } }),
      };
    });
    global.fetch = fetchMock;

    // Backfill batchSize=1 then batchSize=10
    const b1 = await backfillProblemEmbeddings({ batchSize: 1 });
    expect(b1.generated).toBe(1);
    expect(b1.remainingPending).toBe(1);

    const b2 = await backfillProblemEmbeddings({ batchSize: 10 });
    expect(b2.generated).toBe(1);
    expect(b2.remainingPending).toBe(0);

    // Re-running ensureProblemEmbedding for unchanged content skips API call
    const callsBeforeSkip = fetchMock.mock.calls.length;
    const skipRes = await ensureProblemEmbedding(pWater);
    expect(skipRes.ok).toBe(true);
    expect(skipRes.skipped).toBe(true);
    expect(fetchMock.mock.calls.length).toBe(callsBeforeSkip);

    // Semantic search for "Water wastage in cities" (words absent from pWater title)
    const searchRes = await request(app)
      .get("/api/v1/problems/search?q=Water%20wastage%20in%20cities&limit=5")
      .set("Cookie", studentCookie);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.data.meta.searchMode).toBe("semantic");
    expect(searchRes.body.data.problems[0]._id).toBe(String(pWater._id));

    // Keyword fallback when API key is missing
    delete process.env.GEMINI_API_KEY;
    const fallbackRes = await request(app)
      .get("/api/v1/problems/search?q=pipeline%20leakage&limit=5")
      .set("Cookie", studentCookie);
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.body.data.meta.searchMode).toBe("keyword_fallback");
    expect(fallbackRes.body.data.problems[0]._id).toBe(String(pWater._id));

    // Admin discovery stats & backfill endpoint
    const statsRes = await request(app)
      .get("/api/v1/admin/discovery/stats")
      .set("Cookie", adminCookie);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.data.embeddings.readyEmbeddings).toBe(2);
    expect(statsRes.body.data.embeddings.coveragePercent).toBe(100);

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });

  it("classifies drafts, detects duplicate problems, supports admin duplicate review, and discovers related/cross-domain problems", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-stage2-key";

    const { user: reporter, cookie: repCookie } = await createAndLoginUser({
      username: "s2_rep2",
      email: "s2_rep2@test.com",
      fullname: "Reporter Two",
      role: "reporter",
    });
    const { cookie: stuCookie } = await createAndLoginUser({
      username: "s2_stu2",
      email: "s2_stu2@test.com",
      fullname: "Student Two",
      role: "student",
    });
    const { cookie: adminCookie } = await createAndLoginUser({
      username: "s2_adm2",
      email: "s2_adm2@test.com",
      fullname: "Admin Two",
      role: "admin",
    });

    // Rule-based classification for agriculture/crop problem
    const clsRes = await request(app)
      .post("/api/v1/problems/classify")
      .set("Cookie", repCookie)
      .send({
        title: "Farmers cannot identify crop diseases early",
        description: "Need computer vision to detect leaf disease on farm crops",
      });
    expect(clsRes.status).toBe(200);
    expect(clsRes.body.data.category).toBe("agriculture");
    expect(clsRes.body.data.departments).toContain("Computer Engineering");
    expect(clsRes.body.data.skills.length).toBeGreaterThan(0);

    const pExisting = await Problem.create({
      title: "Water leakage in municipal pipelines",
      description: ["Drinking water loss in municipal underground distribution pipes"],
      category: "water",
      problemType: "infrastructure",
      departments: ["Civil Engineering", "Computer Engineering"],
      skills: ["IoT", "Pipeline Monitoring"],
      tags: ["smart_water", "pipeline_monitoring"],
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/p1.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const pCrossDomain = await Problem.create({
      title: "Smart irrigation soil moisture monitoring",
      description: ["Agricultural water conservation using IoT soil sensors"],
      category: "agriculture",
      problemType: "technical",
      departments: ["Agriculture", "Computer Engineering"],
      skills: ["IoT", "Sensor Integration"],
      tags: ["smart_water", "precision_farming"],
      location: { type: "Point", coordinates: [73.9, 18.5] },
      locationType: "rural",
      problemPhoto: "https://example.com/p2.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const pNearDup = await Problem.create({
      title: "Drinking water loss from damaged municipal pipes",
      description: ["Underground municipal pipeline leakage causing drinking water loss"],
      category: "water",
      problemType: "infrastructure",
      departments: ["Civil Engineering", "Computer Engineering"],
      skills: ["IoT", "Pipeline Monitoring"],
      tags: ["smart_water", "pipeline_monitoring"],
      location: { type: "Point", coordinates: [73.81, 18.51] },
      locationType: "urban",
      problemPhoto: "https://example.com/p3.jpg",
      reportedBy: reporter._id,
      verificationStatus: "pending",
    });

    const waterVec = makeVector([0.95, 0.9, 0.1, 0, 0, 0, 0, 0], 8);
    const agWaterVec = makeVector([0.65, 0.6, 0.5, 0.2, 0, 0, 0, 0], 8);

    await ProblemEmbedding.create([
      { problem: pExisting._id, embedding: waterVec, dimensions: 8, model: "gemini-embedding-001", contentHash: "h1", status: "ready" },
      { problem: pCrossDomain._id, embedding: agWaterVec, dimensions: 8, model: "gemini-embedding-001", contentHash: "h2", status: "ready" },
      { problem: pNearDup._id, embedding: waterVec, dimensions: 8, model: "gemini-embedding-001", contentHash: "h3", status: "ready" },
    ]);

    global.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ embedding: { values: waterVec } }),
    }));

    // Duplicate check endpoint
    const dupCheckRes = await request(app)
      .post("/api/v1/problems/check-duplicates")
      .set("Cookie", repCookie)
      .send({
        title: "Drinking water loss caused by damaged underground pipes",
        description: "Municipal pipeline water leakage in city distribution network",
        category: "water",
        departments: ["Civil Engineering", "Computer Engineering"],
        skills: ["IoT", "Pipeline Monitoring"],
        tags: ["smart_water"],
      });
    expect(dupCheckRes.status).toBe(200);
    expect(dupCheckRes.body.data.hasPotentialDuplicates).toBe(true);
    const dupIds = dupCheckRes.body.data.candidates.map((c) => c.problem._id);
    expect(dupIds).toContain(String(pExisting._id));

    // Record duplicate relationship & admin review
    const recorded = await recordDuplicateCandidatesForProblem(pNearDup);
    expect(recorded.length).toBeGreaterThanOrEqual(1);

    const dupListRes = await request(app)
      .get("/api/v1/admin/problems/duplicates?status=pending_review")
      .set("Cookie", adminCookie);
    expect(dupListRes.status).toBe(200);
    expect(dupListRes.body.data.duplicates.length).toBeGreaterThanOrEqual(1);

    const relId = dupListRes.body.data.duplicates[0]._id;
    const reviewRes = await request(app)
      .patch(`/api/v1/admin/problems/duplicates/${relId}`)
      .set("Cookie", adminCookie)
      .send({ duplicateStatus: "dismissed", reviewNote: "Distinct ward" });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.data.duplicateStatus).toBe("dismissed");

    const storedRel = await ProblemRelationship.findById(relId).lean();
    expect(storedRel.duplicateStatus).toBe("dismissed");

    // Related & cross-domain discovery
    const relatedRes = await request(app)
      .get(`/api/v1/problems/${pExisting._id}/related`)
      .set("Cookie", stuCookie);
    expect(relatedRes.status).toBe(200);
    const crossItem = relatedRes.body.data.related.find(
      (r) => String(r.problem._id) === String(pCrossDomain._id)
    );
    expect(crossItem).toBeDefined();
    expect(crossItem.relationshipType).toBe("cross_domain");
    expect(crossItem.isCrossDomain).toBe(true);

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });
});
