import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import { KnowledgeEdge } from "../src/models/knowledge-edge.models.js";
import { KnowledgeNode } from "../src/models/knowledge-node.models.js";
import { computeHandoverReadiness } from "../src/utils/continuity.service.js";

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

describe("Stage 6: Intelligent Project Continuity & Knowledge Transfer System", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("computes deterministic handover readiness score and identifies missing fields", () => {
    const empty = computeHandoverReadiness({});
    expect(empty.overallScore).toBe(0);
    expect(empty.missingInformation.length).toBeGreaterThan(0);

    const rich = computeHandoverReadiness({
      projectOverview: { title: "Water Monitor", problemStatement: "Pipeline leaks" },
      objectives: ["Detect pressure drops"],
      documentationReferences: ["https://example.com/docs"],
      mentorFeedback: "Good architecture",
      architectureSummary: "ESP32 nodes streaming MQTT telemetry into Express + MongoDB.",
      technologyStack: ["Node.js", "ESP32"],
      repositoryReferences: ["https://github.com/org/water-monitor"],
      installationInstructions: "npm install && npm start",
      solutionAttemptReferences: ["a1"],
      testReportReferences: ["t1"],
      lessonReferences: ["l1"],
      knownIssues: ["Battery drain under 5C"],
      completedModules: ["Sensor driver"],
      incompleteModules: ["OTA updates"],
      pendingTasks: [{ title: "Add sleep mode" }],
      recommendedNextSteps: ["Implement deep sleep"],
    });
    expect(rich.overallScore).toBe(100);
    expect(rich.missingInformation).toHaveLength(0);
  });

  it("runs full continuity lifecycle: handover, AI summary, review, request, idempotent child project, lineage, snapshots, and KG sync", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-cont-key";

    const { user: reporter } = await createAndLoginUser({
      username: "c_rep",
      email: "c_rep@test.com",
      fullname: "C Reporter",
      role: "reporter",
    });
    const { user: student1, cookie: s1Cookie } = await createAndLoginUser({
      username: "c_stu1",
      email: "c_stu1@test.com",
      fullname: "Student One",
      role: "student",
    });
    const { user: student2, cookie: s2Cookie } = await createAndLoginUser({
      username: "c_stu2",
      email: "c_stu2@test.com",
      fullname: "Student Two",
      role: "student",
    });
    const { cookie: facultyCookie } = await createAndLoginUser({
      username: "c_fac",
      email: "c_fac@test.com",
      fullname: "Faculty Reviewer",
      role: "faculty",
    });

    const problem = await Problem.create({
      title: "Municipal Water Leakage Detection",
      description: ["Underground pipe leaks waste drinking water in urban zones."],
      category: "water",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      technologies: ["ESP32", "Acoustic Sensor"],
      skills: ["IoT"],
      problemPhoto: "https://example.com/pipe.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const team1 = await Team.create({
      name: "AquaTeam Alpha",
      leader: student1._id,
      teamMembers: [student1._id],
      maxMembers: 4,
    });
    const team2 = await Team.create({
      name: "AquaTeam Beta",
      leader: student2._id,
      teamMembers: [student2._id],
      maxMembers: 4,
    });

    const project = await Project.create({
      projectName: "Smart Pipe Monitor",
      projectDescription: "Acoustic and pressure monitoring prototype for city pipelines.",
      objective: "Detect leaks early",
      expectedSolution: "IoT dashboard + alert engine",
      technologies: ["Node.js", "MongoDB", "ESP32"],
      estimatedDuration: 12,
      problem: problem._id,
      team: team1._id,
      createdBy: student1._id,
      status: "in_progress",
      academicYear: "2025-26",
    });

    // 1. Initialize continuity
    const initRes = await request(app)
      .post(`/api/v1/continuity/projects/${project._id}`)
      .set("Cookie", s1Cookie)
      .send({
        continuityType: "unfinished_project",
        preferredSkills: ["Node.js", "IoT"],
        visibility: "institution",
      });
    expect(initRes.status).toBe(200);
    const continuityId = initRes.body.data._id;

    // 2. Auto-extract handover draft
    const draftRes = await request(app)
      .post(`/api/v1/continuity/projects/${project._id}/handover`)
      .set("Cookie", s1Cookie);
    expect(draftRes.status).toBe(201);
    const handoverId = draftRes.body.data._id;
    expect(draftRes.body.data.readiness.overallScore).toBeGreaterThan(0);

    // 3. Update handover draft
    const patchRes = await request(app)
      .patch(`/api/v1/continuity/handover/${handoverId}`)
      .set("Cookie", s1Cookie)
      .send({
        architectureSummary: "ESP32 sensors send JSON via MQTT to an Express backend storing MongoDB records.",
        repositoryReferences: ["https://github.com/example/smart-pipe"],
        documentationReferences: ["https://example.com/smart-pipe-docs"],
        incompleteModules: ["Deep sleep mode", "Push alerts"],
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.readiness.overallScore).toBeGreaterThan(
      draftRes.body.data.readiness.overallScore
    );

    // 4. Mock Gemini for AI-assisted handover summary (verify cache hit on 2nd call)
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
                    projectSummary: "IoT pipeline leak monitoring prototype ready for power optimization.",
                    completedWork: ["Backend ingestion API"],
                    remainingWork: ["Deep sleep mode", "Push alerts"],
                    knownLimitations: [{ description: "High idle power draw", sourceReference: "draft" }],
                    suggestedNextSteps: ["Implement ESP32 deep sleep"],
                    missingInformation: ["Field test logs"],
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

    const aiRes1 = await request(app)
      .post(`/api/v1/continuity/handover/${handoverId}/generate`)
      .set("Cookie", s1Cookie);
    expect(aiRes1.status).toBe(200);
    expect(aiRes1.body.data.ok).toBe(true);
    expect(aiRes1.body.data.cached).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const aiRes2 = await request(app)
      .post(`/api/v1/continuity/handover/${handoverId}/generate`)
      .set("Cookie", s1Cookie);
    expect(aiRes2.status).toBe(200);
    expect(aiRes2.body.data.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 5. Submit handover
    const submitRes = await request(app)
      .post(`/api/v1/continuity/handover/${handoverId}/submit`)
      .set("Cookie", s1Cookie);
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.reviewStatus).toBe("submitted");

    // 6. RBAC: student cannot review handover
    const forbidRes = await request(app)
      .patch(`/api/v1/continuity/handover/${handoverId}/review`)
      .set("Cookie", s1Cookie)
      .send({ decision: "approved" });
    expect(forbidRes.status).toBe(403);

    // 7. Faculty approves handover -> listed for continuation
    const approveRes = await request(app)
      .patch(`/api/v1/continuity/handover/${handoverId}/review`)
      .set("Cookie", facultyCookie)
      .send({ decision: "approved", reviewComments: "Well documented handover." });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.continuity.availableForContinuation).toBe(true);

    // 8. Discovery list includes the approved continuity project
    const listRes = await request(app)
      .get("/api/v1/continuity/projects?skill=Node")
      .set("Cookie", s2Cookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items.some((i) => String(i._id) === String(continuityId))).toBe(true);

    // 9. Team 2 submits continuation request
    const reqRes = await request(app)
      .post(`/api/v1/continuity/${continuityId}/requests`)
      .set("Cookie", s2Cookie)
      .send({
        requestingTeam: team2._id,
        continuationProposal:
          "We will add deep sleep firmware optimization, battery telemetry, and field alert testing.",
        acknowledgedLimitations: true,
      });
    expect(reqRes.status).toBe(201);
    const reqId = reqRes.body.data._id;

    // 10. Faculty approves request -> creates child project with lineageDepth 1
    const reqApprove1 = await request(app)
      .patch(`/api/v1/continuity/requests/${reqId}/review`)
      .set("Cookie", facultyCookie)
      .send({ decision: "approved" });
    expect(reqApprove1.status).toBe(200);
    const childId = reqApprove1.body.data.continuationProject._id;
    expect(reqApprove1.body.data.continuationProject.lineageDepth).toBe(1);
    expect(String(reqApprove1.body.data.continuationProject.parentProject)).toBe(String(project._id));

    // Idempotent re-approval returns the same child project
    const reqApprove2 = await request(app)
      .patch(`/api/v1/continuity/requests/${reqId}/review`)
      .set("Cookie", facultyCookie)
      .send({ decision: "approved" });
    expect(String(reqApprove2.body.data.continuationProject._id)).toBe(String(childId));

    // 11. Lineage endpoint returns both parent and child
    const lineageRes = await request(app)
      .get(`/api/v1/continuity/projects/${childId}/lineage`)
      .set("Cookie", s2Cookie);
    expect(lineageRes.status).toBe(200);
    expect(lineageRes.body.data.generations.length).toBe(2);

    // 12. Snapshot creation & comparison
    const snapRes = await request(app)
      .post(`/api/v1/continuity/projects/${project._id}/snapshots`)
      .set("Cookie", s1Cookie)
      .send({ reason: "post_handover" });
    expect(snapRes.status).toBe(201);

    const cmpRes = await request(app)
      .get(`/api/v1/continuity/projects/${project._id}/comparison`)
      .set("Cookie", s1Cookie);
    expect(cmpRes.status).toBe(200);
    expect(cmpRes.body.data.available).toBe(true);

    // 13. Knowledge Graph edges created
    const childNode = await KnowledgeNode.findOne({ entityId: childId }).lean();
    expect(childNode).toBeTruthy();
    const edges = await KnowledgeEdge.find({ sourceNode: childNode._id }).lean();
    const relTypes = edges.map((e) => e.relationshipType);
    expect(relTypes).toContain("CONTINUES");
    expect(relTypes).toContain("DERIVED_FROM");

    process.env.GEMINI_API_KEY = savedKey;
  });
});
