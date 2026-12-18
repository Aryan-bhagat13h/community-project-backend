import dotenv from "dotenv";
dotenv.config();

import { describe, it, expect, vi, afterEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Problem } from "../src/models/problem.models.js";
import { AuditLog } from "../src/models/audit-log.models.js";
import { Notification } from "../src/models/notification.models.js";
import { verifyProblemWithAI } from "../src/utils/problem-verification.service.js";

const PHOTO_URL = "https://res.cloudinary.com/demo/image/upload/sample.jpg";

async function createAndLoginUser({ username, email, fullname, role }) {
  if (role === "admin") {
    await User.create({
      username,
      email,
      fullname,
      password: "Password123!",
      role: "admin",
    });
  } else {
    const regRes = await request(app).post("/api/v1/users/register").send({
      username,
      email,
      fullname,
      password: "Password123!",
      role,
    });
    expect(regRes.status).toBe(201);
  }

  const loginRes = await request(app).post("/api/v1/users/login").send({
    email,
    password: "Password123!",
  });
  expect(loginRes.status).toBe(200);
  return {
    user: loginRes.body.data.user,
    cookie: loginRes.headers["set-cookie"],
  };
}

async function createPendingProblem(reporterId, overrides = {}) {
  return Problem.create({
    title: "Village Borewell Contamination",
    description: [
      "Seasonal bacterial contamination in three village borewells affecting drinking water quality after heavy rain.",
    ],
    category: "water",
    subCategory: ["drinking_water"],
    problemType: "environmental",
    currentSituation: ["Residents boil water manually without testing"],
    expectedOutcome: ["Low-cost water quality monitoring and filtration alert system"],
    location: { type: "Point", coordinates: [73.3, 18.1] },
    locationType: "rural",
    isPopulationAffected: true,
    approxNoPeopleAffected: 400,
    hasAffectedGroups: true,
    affectedGroups: ["local_residents", "children"],
    problemPhoto: PHOTO_URL,
    reportedBy: reporterId,
    ...overrides,
  });
}

describe("AI Problem Auto-Verification", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("auto-verifies high-confidence genuine problems, sets skills/severity/urgency, logs audit, and notifies reporter", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "av_rep_1",
      email: "av_rep_1@test.com",
      fullname: "Reporter One",
      role: "reporter",
    });
    const problem = await createPendingProblem(reporter._id);

    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "dummy_test_key";
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    decision: "verified",
                    confidence: 92,
                    severity: "high",
                    urgency: "urgent",
                    skills: ["IoT Sensors", "Water Quality Testing", "Python"],
                    reason: "Clear, actionable rural water safety problem with defined scope.",
                  }),
                },
              ],
            },
          },
        ],
      }),
    });

    const outcome = await verifyProblemWithAI(problem);
    expect(outcome.applied).toBe(true);
    expect(outcome.problem.verificationStatus).toBe("verified");
    expect(outcome.problem.severity).toBe("high");
    expect(outcome.problem.urgency).toBe("urgent");
    expect(outcome.problem.skills).toEqual(["IoT Sensors", "Water Quality Testing", "Python"]);
    expect(outcome.problem.aiVerification.reviewed).toBe(true);
    expect(outcome.problem.aiVerification.confidence).toBe(92);

    const audit = await AuditLog.findOne({ targetId: problem._id, action: "problem_verified" }).lean();
    expect(audit).toBeTruthy();
    expect(audit.details.automatedBy).toBe("gemini-ai");

    const notif = await Notification.findOne({ recipient: reporter._id, relatedId: problem._id }).lean();
    expect(notif).toBeTruthy();

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });

  it("auto-rejects high-confidence spam and routes low-confidence items to under_review", async () => {
    const { user: reporter } = await createAndLoginUser({
      username: "av_rep_2",
      email: "av_rep_2@test.com",
      fullname: "Reporter Two",
      role: "reporter",
    });
    const spamProblem = await createPendingProblem(reporter._id, {
      title: "Buy cheap followers now!!!",
      description: ["asdfasdf spam link"],
    });
    const ambiguousProblem = await createPendingProblem(reporter._id, {
      title: "Unclear Campus Issue",
      description: ["Something seems broken somewhere."],
    });

    const savedKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = "dummy_test_key";
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      decision: "rejected",
                      confidence: 96,
                      severity: "low",
                      urgency: "low",
                      skills: [],
                      reason: "Promotional spam with no actionable community problem.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      decision: "verified",
                      confidence: 52,
                      severity: "low",
                      urgency: "low",
                      skills: [],
                      reason: "Insufficient detail; needs human review.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
      });

    const spamOut = await verifyProblemWithAI(spamProblem);
    expect(spamOut.problem.verificationStatus).toBe("rejected");
    expect(spamOut.problem.isRejected).toBe(true);

    const ambOut = await verifyProblemWithAI(ambiguousProblem);
    expect(ambOut.problem.verificationStatus).toBe("under_review");

    if (savedKey) process.env.GEMINI_API_KEY = savedKey;
    else delete process.env.GEMINI_API_KEY;
  });

  it("supports admin batch auto-verify endpoint and blocks non-admins", async () => {
    const { user: reporter, cookie: repCookie } = await createAndLoginUser({
      username: "av_rep_3",
      email: "av_rep_3@test.com",
      fullname: "Reporter Three",
      role: "reporter",
    });
    const { cookie: adminCookie } = await createAndLoginUser({
      username: "av_admin",
      email: "av_admin@test.com",
      fullname: "Admin User",
      role: "admin",
    });

    await createPendingProblem(reporter._id);

    const forbiddenRes = await request(app)
      .post("/api/v1/admin/problems/auto-verify")
      .set("Cookie", repCookie);
    expect(forbiddenRes.status).toBe(403);

    if (!process.env.GEMINI_API_KEY?.trim()) {
      console.warn("Skipping live batch Gemini test: GEMINI_API_KEY not set");
      return;
    }

    const adminRes = await request(app)
      .post("/api/v1/admin/problems/auto-verify")
      .set("Cookie", adminCookie)
      .send({ limit: 5 });
    expect(adminRes.status).toBe(200);
    expect(adminRes.body.data.processed).toBe(1);
    expect(adminRes.body.data.results[0].applied).toBe(true);
    expect(adminRes.body.data.results[0].verificationStatus).toBe("verified");
    console.log("Live AI Auto-Verify result:", adminRes.body.data.results[0]);
  });
});
