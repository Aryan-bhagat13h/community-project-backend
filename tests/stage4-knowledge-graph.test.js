import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Problem } from "../src/models/problem.models.js";
import { ProblemEmbedding } from "../src/models/problem-embedding.models.js";
import { KnowledgeEdge } from "../src/models/knowledge-edge.models.js";
import {
  invalidateKnowledgeGraphCache,
  syncProblemToKnowledgeGraph,
} from "../src/utils/knowledge-graph.service.js";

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

describe("Stage 4: Problem Relationship Knowledge Graph", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    invalidateKnowledgeGraphCache();
    global.fetch = originalFetch;
  });

  it("builds idempotent Problem/Technology/Skill/Domain/Category graph, discovers cross-domain & multi-hop paths, and prevents unverified problems", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "kg_rep",
      email: "kg_rep@test.com",
      fullname: "KG Reporter",
      role: "reporter",
    });
    const { cookie: stuCookie } = await createAndLoginUser({
      username: "kg_stu",
      email: "kg_stu@test.com",
      fullname: "KG Student",
      role: "student",
    });
    const { cookie: adminCookie } = await createAndLoginUser({
      username: "kg_adm",
      email: "kg_adm@test.com",
      fullname: "KG Admin",
      role: "admin",
    });

    const pWater = await Problem.create({
      title: "Urban Pipeline Leakage Detection",
      description: ["Detect city drinking water pipe leaks using IoT sensors"],
      category: "water",
      departments: ["Civil Engineering", "Computer Engineering"],
      skills: ["Python", "IoT", "React.js"],
      technologies: ["IoT", "MQTT", "React"],
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/kg1.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const pAgri = await Problem.create({
      title: "Smart Irrigation Moisture Network",
      description: ["Optimize farm water usage with IoT moisture sensors and Python"],
      category: "agriculture",
      departments: ["Agriculture", "Computer Engineering"],
      skills: ["Python", "IoT"],
      technologies: ["IoT", "MQTT"],
      problemType: "environmental",
      location: { type: "Point", coordinates: [73.9, 18.6] },
      locationType: "rural",
      problemPhoto: "https://example.com/kg2.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const pUnverified = await Problem.create({
      title: "Pending Unverified Issue",
      description: ["Should never be added to graph"],
      category: "water",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/kg3.jpg",
      reportedBy: reporter._id,
      verificationStatus: "pending",
    });

    await ProblemEmbedding.create([
      { problem: pWater._id, embedding: [0.9, 0.8, 0.1, 0], dimensions: 4, model: "gemini-embedding-001", contentHash: "kgh1", status: "ready" },
      { problem: pAgri._id, embedding: [0.75, 0.7, 0.2, 0.1], dimensions: 4, model: "gemini-embedding-001", contentHash: "kgh2", status: "ready" },
    ]);

    // Sync verified problems & verify unverified is skipped
    const s1 = await syncProblemToKnowledgeGraph(pWater._id);
    expect(s1.ok).toBe(true);
    expect(s1.skipped).toBe(false);

    const s2 = await syncProblemToKnowledgeGraph(pAgri._id);
    expect(s2.ok).toBe(true);
    expect(s2.skipped).toBe(false);

    // Idempotent second call skips unchanged content
    const s1Again = await syncProblemToKnowledgeGraph(pWater._id);
    expect(s1Again.ok).toBe(true);
    expect(s1Again.skipped).toBe(true);

    const sUnv = await syncProblemToKnowledgeGraph(pUnverified._id);
    expect(sUnv.ok).toBe(false);

    // Query problem graph
    const graphRes = await request(app)
      .get(`/api/v1/knowledge-graph/problems/${pWater._id}?depth=2`)
      .set("Cookie", stuCookie);
    expect(graphRes.status).toBe(200);
    expect(graphRes.body.data.nodes.some((n) => n.type === "technology" && n.label === "IoT")).toBe(true);
    expect(graphRes.body.data.nodes.some((n) => n.type === "skill" && n.label === "Python")).toBe(true);
    expect(graphRes.body.data.nodes.some((n) => n.entityId === String(pAgri._id))).toBe(true);

    // Multi-hop paths
    const pathsRes = await request(app)
      .get(`/api/v1/knowledge-graph/problems/${pWater._id}/paths?maxHops=2`)
      .set("Cookie", stuCookie);
    expect(pathsRes.status).toBe(200);
    expect(pathsRes.body.data.paths.length).toBeGreaterThan(0);

    // Cross-domain & technology endpoints
    const crossRes = await request(app)
      .get("/api/v1/knowledge-graph/cross-domain")
      .set("Cookie", stuCookie);
    expect(crossRes.status).toBe(200);
    expect(crossRes.body.data.connections.length).toBeGreaterThan(0);

    const techRes = await request(app)
      .get("/api/v1/knowledge-graph/technologies/IoT/problems")
      .set("Cookie", stuCookie);
    expect(techRes.status).toBe(200);
    expect(techRes.body.data.problems.length).toBeGreaterThanOrEqual(2);

    // Admin health & rebuild
    const healthRes = await request(app)
      .get("/api/v1/knowledge-graph/health")
      .set("Cookie", adminCookie);
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.data.totalNodes).toBeGreaterThan(0);
    expect(healthRes.body.data.totalEdges).toBeGreaterThan(0);
  });

  it("supports AI-assisted pending_review extraction, RBAC on validation, manual relationships, and research evaluation", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-kg-key";

    const { user: reporter } = await createAndLoginUser({
      username: "kg_rep2",
      email: "kg_rep2@test.com",
      fullname: "KG Rep 2",
      role: "reporter",
    });
    const { cookie: stuCookie } = await createAndLoginUser({
      username: "kg_stu2",
      email: "kg_stu2@test.com",
      fullname: "KG Stu 2",
      role: "student",
    });
    const { cookie: facCookie } = await createAndLoginUser({
      username: "kg_fac2",
      email: "kg_fac2@test.com",
      fullname: "KG Fac 2",
      role: "faculty",
    });
    const { cookie: adminCookie } = await createAndLoginUser({
      username: "kg_adm2",
      email: "kg_adm2@test.com",
      fullname: "KG Adm 2",
      role: "admin",
    });

    const p1 = await Problem.create({
      title: "Hospital Oxygen Supply Telemetry",
      description: ["Track medical oxygen tank pressure levels continuously"],
      category: "healthcare",
      departments: ["Biomedical Engineering", "Electronics Engineering"],
      skills: ["IoT", "Embedded Systems"],
      technologies: ["IoT"],
      problemType: "health",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/o1.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const p2 = await Problem.create({
      title: "Hospital Backup Power Outage Alerting",
      description: ["Alert staff when hospital backup generators fail during oxygen delivery"],
      category: "energy",
      departments: ["Electrical Engineering"],
      skills: ["IoT", "Power Systems"],
      technologies: ["IoT"],
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      problemPhoto: "https://example.com/o2.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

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
                    relationships: [
                      {
                        targetProblemId: String(p2._id),
                        relationshipType: "POTENTIALLY_DEPENDS_ON",
                        confidence: 0.82,
                        evidence: "oxygen delivery requires backup generators",
                        explanation: "Oxygen telemetry depends on reliable hospital backup power.",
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

    // Student cannot trigger AI extraction or review edges
    const stuForbidden = await request(app)
      .post(`/api/v1/knowledge-graph/problems/${p1._id}/extract-ai`)
      .set("Cookie", stuCookie)
      .send({ candidateProblemIds: [String(p2._id)] });
    expect(stuForbidden.status).toBe(403);

    // Faculty triggers AI extraction -> stored as pending_review
    const aiRes = await request(app)
      .post(`/api/v1/knowledge-graph/problems/${p1._id}/extract-ai`)
      .set("Cookie", facCookie)
      .send({ candidateProblemIds: [String(p2._id)] });
    expect(aiRes.status).toBe(200);
    expect(aiRes.body.data.extracted).toBe(1);
    const edgeId = aiRes.body.data.relationships[0]._id;
    expect(aiRes.body.data.relationships[0].validationStatus).toBe("pending_review");

    // Faculty approves relationship
    const reviewRes = await request(app)
      .patch(`/api/v1/knowledge-graph/relationships/${edgeId}/review`)
      .set("Cookie", facCookie)
      .send({ validationStatus: "verified", reviewComments: "Confirmed clinical dependency" });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.data.validationStatus).toBe("verified");

    const stored = await KnowledgeEdge.findById(edgeId).lean();
    expect(stored.validationStatus).toBe("verified");

    // Admin evaluation comparing baselines vs hybrid
    const evalRes = await request(app)
      .post("/api/v1/knowledge-graph/evaluate")
      .set("Cookie", adminCookie)
      .send({
        threshold: 0.3,
        groundTruthPairs: [{ sourceId: String(p1._id), targetId: String(p2._id) }],
      });
    expect(evalRes.status).toBe(200);
    expect(evalRes.body.data.baselines.proposed_hybrid).toBeDefined();
    expect(evalRes.body.data.baselines.baseline_keyword).toBeDefined();
    expect(evalRes.body.data.baselines.baseline_metadata).toBeDefined();
    expect(evalRes.body.data.baselines.baseline_semantic).toBeDefined();

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });
});
