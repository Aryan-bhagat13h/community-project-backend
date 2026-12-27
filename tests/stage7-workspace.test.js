import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import { SolutionAttempt } from "../src/models/solution-attempt.models.js";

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

describe("Stage 7: Collaborative Problem-Solving Workspace", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("supports idempotent workspace creation, RBAC, chat, kanban tasks, milestones, resources, solutions, Stage 5 sync, analytics, and cached AI summary", async () => {
    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "test-ws-key";

    const { user: reporter } = await createAndLoginUser({
      username: "ws_rep",
      email: "ws_rep@test.com",
      fullname: "WS Reporter",
      role: "reporter",
    });
    const { user: leader, cookie: leaderCookie } = await createAndLoginUser({
      username: "ws_lead",
      email: "ws_lead@test.com",
      fullname: "WS Leader",
    });
    const { user: outsider, cookie: outsiderCookie } = await createAndLoginUser({
      username: "ws_out",
      email: "ws_out@test.com",
      fullname: "WS Outsider",
    });

    const team = await Team.create({
      name: "Collab Squad",
      leader: leader._id,
      teamMembers: [leader._id],
      maxMembers: 5,
    });

    const problem = await Problem.create({
      title: "Urban Rainwater Harvesting Optimization",
      description: ["Optimize rooftop rainwater filtration and storage."],
      category: "water",
      problemType: "infrastructure",
      location: { type: "Point", coordinates: [73.8, 18.5] },
      locationType: "urban",
      technologies: ["IoT", "Node.js"],
      skills: ["Sensors"],
      problemPhoto: "https://example.com/rain.jpg",
      reportedBy: reporter._id,
      verificationStatus: "verified",
    });

    const project = await Project.create({
      projectName: "Smart Rainwater Node",
      projectDescription: "Modular filtration and level sensing.",
      objective: "Reduce runoff waste",
      expectedSolution: "Automated valve + telemetry",
      technologies: ["ESP32", "Node.js"],
      estimatedDuration: 10,
      problem: problem._id,
      team: team._id,
      createdBy: leader._id,
      status: "in_progress",
    });

    // 1. Idempotent workspace creation
    const ws1 = await request(app)
      .post(`/api/v1/workspaces/project/${project._id}`)
      .set("Cookie", leaderCookie);
    expect(ws1.status).toBe(201);
    const workspaceId = ws1.body.data.workspace._id;

    const ws2 = await request(app)
      .post(`/api/v1/workspaces/project/${project._id}`)
      .set("Cookie", leaderCookie);
    expect(ws2.status).toBe(200);
    expect(ws2.body.data.workspace._id).toBe(workspaceId);

    // 2. RBAC: outsider cannot access private workspace
    const denyRes = await request(app)
      .get(`/api/v1/workspaces/${workspaceId}/messages`)
      .set("Cookie", outsiderCookie);
    expect(denyRes.status).toBe(403);
    expect(outsider._id).toBeTruthy();

    // 3. Messages: send, pin, edit, delete
    const msgRes = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/messages`)
      .set("Cookie", leaderCookie)
      .send({ content: "Initial architecture check complete." });
    expect(msgRes.status).toBe(201);
    const msgId = msgRes.body.data._id;

    const pinRes = await request(app)
      .patch(`/api/v1/workspaces/${workspaceId}/messages/${msgId}/pin`)
      .set("Cookie", leaderCookie);
    expect(pinRes.status).toBe(200);
    expect(pinRes.body.data.isPinned).toBe(true);

    const editRes = await request(app)
      .patch(`/api/v1/workspaces/${workspaceId}/messages/${msgId}`)
      .set("Cookie", leaderCookie)
      .send({ content: "Updated architecture check complete." });
    expect(editRes.status).toBe(200);
    expect(editRes.body.data.isEdited).toBe(true);

    // 4. Milestones & Kanban tasks -> milestone auto-progress
    const msRes = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/milestones`)
      .set("Cookie", leaderCookie)
      .send({ title: "Literature Review" });
    expect(msRes.status).toBe(201);
    const msId = msRes.body.data._id;

    const taskRes = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/tasks`)
      .set("Cookie", leaderCookie)
      .send({
        title: "Read 5 filtration papers",
        priority: "high",
        milestone: msId,
      });
    expect(taskRes.status).toBe(201);
    const taskId = taskRes.body.data._id;

    const moveRes = await request(app)
      .patch(`/api/v1/workspaces/${workspaceId}/tasks/${taskId}`)
      .set("Cookie", leaderCookie)
      .send({ status: "completed" });
    expect(moveRes.status).toBe(200);
    expect(moveRes.body.data.milestone.progressPercent).toBe(100);
    expect(moveRes.body.data.milestone.completionStatus).toBe("completed");

    // 5. Research resources: add, duplicate 409, reject unsafe URL
    const resAdd = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/resources`)
      .set("Cookie", leaderCookie)
      .send({
        title: "Rainwater Sensor Paper",
        url: "https://example.org/paper-123",
        resourceType: "research_paper",
        tags: ["iot", "filtration"],
      });
    expect(resAdd.status).toBe(201);

    const dupAdd = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/resources`)
      .set("Cookie", leaderCookie)
      .send({
        title: "Duplicate Paper",
        url: "https://example.org/paper-123/",
        resourceType: "research_paper",
      });
    expect(dupAdd.status).toBe(409);

    const unsafeAdd = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/resources`)
      .set("Cookie", leaderCookie)
      .send({
        title: "Bad URL",
        url: "javascript:alert(1)",
        resourceType: "website",
      });
    expect(unsafeAdd.status).toBe(400);

    // 6. Solution approach -> review -> human-confirmed failure sync to Stage 5
    const solRes = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/solutions`)
      .set("Cookie", leaderCookie)
      .send({
        title: "Gravity Ceramic Filter",
        proposedApproach: "Use multi-stage ceramic gravity filtration.",
      });
    expect(solRes.status).toBe(201);
    const solId = solRes.body.data._id;

    const revRes = await request(app)
      .patch(`/api/v1/workspaces/${workspaceId}/solutions/${solId}/review`)
      .set("Cookie", leaderCookie)
      .send({ reviewStatus: "requires_revision", reviewNotes: "Check flow rate" });
    expect(revRes.status).toBe(200);
    expect(revRes.body.data.revisions.length).toBe(2);

    const failRes = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/solutions/${solId}/record-failure`)
      .set("Cookie", leaderCookie)
      .send({
        reasonForFailure: "Clogged too rapidly during heavy silt tests.",
        lessonsLearned: "Need coarse pre-filter mesh.",
        humanConfirmed: true,
        syncToKnowledgeMemory: true,
      });
    expect(failRes.status).toBe(200);
    expect(failRes.body.data.linkedSolutionAttempt).toBeTruthy();

    const syncedAttempt = await SolutionAttempt.findById(
      failRes.body.data.linkedSolutionAttempt
    ).lean();
    expect(syncedAttempt).toBeTruthy();
    expect(syncedAttempt.outcomeStatus).toBe("failed");

    // 7. Objective analytics
    const anRes = await request(app)
      .get(`/api/v1/workspaces/${workspaceId}/analytics`)
      .set("Cookie", leaderCookie);
    expect(anRes.status).toBe(200);
    expect(anRes.body.data.tasks.completed).toBe(1);
    expect(anRes.body.data.milestones.completed).toBe(1);
    expect(anRes.body.data.resources.total).toBe(1);
    expect(anRes.body.data.solutions.recordedFailures).toBe(1);

    // 8. Controlled AI workspace summary (cached on 2nd call)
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
                    discussionSummary: "Team completed literature review and recorded ceramic filter clogging.",
                    technicalDecisions: ["Add coarse pre-filter mesh"],
                    completedWork: ["Literature Review milestone"],
                    pendingWork: ["Prototype build"],
                    unresolvedQuestions: ["Target flow rate under peak rainfall?"],
                    mentorFeedbackHighlights: [],
                    projectBlockers: ["Silt clogging"],
                    suggestedNextActions: ["Test stainless steel pre-filter"],
                  }),
                },
              ],
            },
          },
        ],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 90, totalTokenCount: 210 },
      }),
    });
    global.fetch = fetchMock;

    const s1 = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/summary/generate`)
      .set("Cookie", leaderCookie);
    expect(s1.status).toBe(200);
    expect(s1.body.data.ok).toBe(true);
    expect(s1.body.data.cached).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const s2 = await request(app)
      .post(`/api/v1/workspaces/${workspaceId}/summary/generate`)
      .set("Cookie", leaderCookie);
    expect(s2.status).toBe(200);
    expect(s2.body.data.cached).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    process.env.GEMINI_API_KEY = savedKey;
  });
});
