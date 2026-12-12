import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Profile } from "../src/models/profile.models.js";
import { AdminProfile } from "../src/models/admin-profile.models.js";
import { FacultyProfile } from "../src/models/faculty-profile.models.js";
import { ReporterProfile } from "../src/models/reporter-profile.models.js";
import { Project } from "../src/models/project.models.js";

vi.mock("../src/utils/cloudinary.js", () => ({
  uploadOnCloudinary: vi.fn().mockResolvedValue({
    secure_url: "https://res.cloudinary.com/demo/image/upload/v123/file.pdf",
    url: "http://res.cloudinary.com/demo/image/upload/v123/file.pdf",
    public_id: "demo/file_123",
  }),
  deleteFromCloudinary: vi.fn().mockResolvedValue({ result: "ok" }),
}));

vi.mock("../src/utils/mail.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sendEventMail: vi.fn().mockResolvedValue({ messageId: "mock-msg-id" }),
  };
});

describe("SolveSphere End-to-End Lifecycle & Security Audit", () => {
  let reporterCookie;
  let adminCookie;
  let studentCookie;
  let outsiderCookie;
  let facultyCookie;
  let facultyProfile;

  beforeEach(async () => {
    vi.clearAllMocks();

    const reporter = await User.create({
      fullname: "Civic Reporter",
      email: "reporter@solvesphere.test",
      username: "civicreporter",
      password: "Password123",
      role: "reporter",
    });
    const repProfile = await ReporterProfile.create({
      reporterType: "citizen",
      verificationStatus: "verified",
    });
    await Profile.create({
      user: reporter._id,
      name: reporter.fullname,
      phone: "+919900000001",
      profilePhoto: "https://example.com/rep.jpg",
      roleProfile: repProfile._id,
      roleProfileModel: "ReporterProfile",
    });

    const admin = await User.create({
      fullname: "System Admin",
      email: "admin@solvesphere.test",
      username: "sysadmin",
      password: "Password123",
      role: "admin",
    });
    const adminProfile = await AdminProfile.create({ adminType: "super_admin" });
    await Profile.create({
      user: admin._id,
      name: admin.fullname,
      phone: "+919900000002",
      profilePhoto: "https://example.com/adm.jpg",
      roleProfile: adminProfile._id,
      roleProfileModel: "AdminProfile",
    });

    await User.create({
      fullname: "Team Leader",
      email: "leader@solvesphere.test",
      username: "teamleader",
      password: "Password123",
      role: "student",
    });

    await User.create({
      fullname: "Outsider Student",
      email: "outsider@solvesphere.test",
      username: "outsiderstudent",
      password: "Password123",
      role: "student",
    });

    const faculty = await User.create({
      fullname: "Dr. Mentor",
      email: "faculty@solvesphere.test",
      username: "drmentor",
      password: "Password123",
      role: "faculty",
    });
    facultyProfile = await FacultyProfile.create({
      institution: "SolveSphere Institute",
      department: "CSE",
      expertise: ["IoT", "Water", "Sensors"],
      verificationStatus: "verified",
    });
    await Profile.create({
      user: faculty._id,
      name: faculty.fullname,
      phone: "+919900000003",
      profilePhoto: "https://example.com/fac.jpg",
      roleProfile: facultyProfile._id,
      roleProfileModel: "FacultyProfile",
    });

    const login = async (email) => {
      const res = await request(app)
        .post("/api/v1/users/login")
        .send({ email, password: "Password123" });
      return res.headers["set-cookie"];
    };

    reporterCookie = await login("reporter@solvesphere.test");
    adminCookie = await login("admin@solvesphere.test");
    studentCookie = await login("leader@solvesphere.test");
    outsiderCookie = await login("outsider@solvesphere.test");
    facultyCookie = await login("faculty@solvesphere.test");
  });

  it("executes the full lifecycle from Problem Submission through Impact Assessment & blocks unauthorized modifications", async () => {
    // 1. Problem Submission (Reporter)
    const probRes = await request(app)
      .post("/api/v1/problems")
      .set("Cookie", reporterCookie)
      .field("title", "Contaminated Borewell Water in Sector 9")
      .field("description", "High turbidity and foul odor in community borewell.")
      .field("category", "water")
      .field("problemType", "health")
      .field("preferredCommunication", "email")
      .field("coordinates", JSON.stringify([77.21, 28.61]))
      .field("locationType", "urban")
      .field("isPopulationAffected", "true")
      .field("approxNoPeopleAffected", "450")
      .field("hasAffectedGroups", "false")
      .attach("problemPhoto", Buffer.from("img"), "borewell.jpg");

    expect(probRes.status).toBe(201);
    const problemId = probRes.body.data._id;

    // 2. Verification (Admin)
    const verifyRes = await request(app)
      .patch(`/api/v1/admin/problems/${problemId}/status`)
      .set("Cookie", adminCookie)
      .send({ verificationStatus: "verified" });
    expect(verifyRes.status).toBe(200);

    // 3. Adoption (Student)
    const adoptRes = await request(app)
      .post(`/api/v1/students/problems/${problemId}/adopt`)
      .set("Cookie", studentCookie);
    expect(adoptRes.status).toBe(200);

    // 4. Team & Project Creation (Student)
    const teamRes = await request(app)
      .post("/api/v1/teams")
      .set("Cookie", studentCookie)
      .send({ name: "AquaGuard", description: "Water safety team", maxMembers: 4 });
    expect(teamRes.status).toBe(201);
    const teamId = teamRes.body.data._id;

    const projRes = await request(app)
      .post("/api/v1/students/projects")
      .set("Cookie", studentCookie)
      .send({
        projectName: "AquaGuard Sensor Node",
        objective: "Monitor borewell water quality continuously",
        expectedSolution: "IoT turbidity & pH monitor with alerts",
        technologies: ["IoT", "Node.js", "MongoDB"],
        problemId,
        teamId,
      });
    expect(projRes.status).toBe(201);
    const projectId = projRes.body.data._id;

    // Mentorship Request & Acceptance
    const mentorReqRes = await request(app)
      .post(`/api/v1/students/teams/${teamId}/mentors/${facultyProfile._id}/request`)
      .set("Cookie", studentCookie);
    expect(mentorReqRes.status).toBe(201);

    const mentorAcceptRes = await request(app)
      .patch("/api/v1/faculty/mentorship-requests/accept")
      .set("Cookie", facultyCookie);
    expect(mentorAcceptRes.status).toBe(200);

    // 5. Proposal -> Submit -> Approve
    const propRes = await request(app)
      .post("/api/v1/proposals")
      .set("Cookie", studentCookie)
      .send({
        projectId,
        title: "AquaGuard Proposal",
        peopleAffected: 450,
        solutionDescription: "Deploy solar-powered IoT water quality sensors.",
        howItWorks: "Sensors sample every 10 minutes and push readings via MQTT.",
      });
    expect(propRes.status).toBe(201);
    const proposalId = propRes.body.data._id;

    // Outsider cannot modify another team's proposal
    const outsiderPropPatch = await request(app)
      .patch(`/api/v1/proposals/${proposalId}`)
      .set("Cookie", outsiderCookie)
      .send({ title: "Hijacked Proposal" });
    expect(outsiderPropPatch.status).toBe(404);

    await request(app).post(`/api/v1/proposals/${proposalId}/submit`).set("Cookie", studentCookie);
    const propApproveRes = await request(app)
      .patch(`/api/v1/faculty/proposals/${proposalId}/accept`)
      .set("Cookie", facultyCookie);
    expect(propApproveRes.status).toBe(200);

    // 6. Prototype -> Submit -> Approve
    const protoRes = await request(app)
      .post(`/api/v1/projects/${projectId}/prototypes`)
      .set("Cookie", studentCookie)
      .send({
        title: "AquaGuard v1 Hardware",
        description: "ESP32 + turbidity probe + solar battery pack",
        type: "hardware",
        technologies: ["ESP32", "MQTT"],
        completedFeatures: ["Real-time turbidity sensing"],
        testingSummary: "Bench tested with 10 calibration solutions",
        testingResults: "Accuracy within 2% NTU across all samples",
        demoUrl: "https://example.com/aquaguard-demo",
      });
    expect(protoRes.status).toBe(201);
    const prototypeId = protoRes.body.data._id;

    const protoSubmitRes = await request(app)
      .post(`/api/v1/prototypes/${prototypeId}/submit`)
      .set("Cookie", studentCookie);
    expect(protoSubmitRes.status).toBe(200);

    const protoApproveRes = await request(app)
      .post(`/api/v1/faculty/prototypes/${prototypeId}/approve`)
      .set("Cookie", facultyCookie)
      .send({ feedback: "Hardware design and telemetry verified." });
    expect(protoApproveRes.status).toBe(200);

    // 7. Testing -> Evidence -> Submit -> Approve
    const testRes = await request(app)
      .post(`/api/v1/test-reports/prototypes/${prototypeId}`)
      .set("Cookie", studentCookie)
      .send({
        title: "Field Accuracy Test",
        description: "Tested across 20 borewell samples",
        testingMethod: "field_testing",
        testingSummary: "Measured NTU against lab reference",
        testCases: [
          {
            name: "Turbidity calibration",
            expectedResult: "Within 2% NTU",
            actualResult: "1.5% NTU variance",
            status: "passed",
          },
        ],
      });
    expect(testRes.status).toBe(201);
    const testReportId = testRes.body.data._id;

    const evRes = await request(app)
      .post(`/api/v1/test-reports/${testReportId}/evidence`)
      .set("Cookie", studentCookie)
      .attach("files", Buffer.from("pdf"), "results.pdf");
    expect(evRes.status).toBe(201);

    const testSubmitRes = await request(app)
      .post(`/api/v1/test-reports/${testReportId}/submit`)
      .set("Cookie", studentCookie);
    expect(testSubmitRes.status).toBe(200);
    const testApproveRes = await request(app)
      .post(`/api/v1/faculty/test-reports/${testReportId}/approve`)
      .set("Cookie", facultyCookie)
      .send({
        testingMethodScore: 5,
        testCoverageScore: 4,
        resultAccuracyScore: 5,
        evidenceScore: 5,
        feedback: "Strong field validation.",
      });
    expect(testApproveRes.status).toBe(200);

    // 8. Final Report & Impact Assessment -> Document -> Submit -> Evaluate
    const finalRes = await request(app)
      .post(`/api/v1/final-reports/projects/${projectId}`)
      .set("Cookie", studentCookie)
      .send({
        title: "AquaGuard Final Report",
        executiveSummary: "Deployed and validated real-time water monitoring in Sector 9.",
        problemStatement: "Community lacked early warning for borewell contamination.",
        solutionOverview: "Solar IoT sensor nodes with threshold alerting.",
        methodology: "Iterative hardware prototyping and field calibration.",
        implementationDetails: "ESP32 firmware + Node.js/MongoDB backend.",
        outcomesAndResults: "95% sensor accuracy across 20 field samples.",
        impactAssessment: {
          peopleBenefited: 450,
          communitiesImpacted: ["Sector 9"],
          impactSummary: "450 residents now receive contamination alerts within 10 minutes.",
          sustainabilityPlan: "Local ward committee maintains solar battery and probes.",
        },
      });
    expect(finalRes.status).toBe(201);
    const finalReportId = finalRes.body.data._id;

    await request(app)
      .post(`/api/v1/final-reports/${finalReportId}/documents`)
      .set("Cookie", studentCookie)
      .field("category", "final_report_pdf")
      .attach("files", Buffer.from("pdf"), "final.pdf");

    await request(app).post(`/api/v1/final-reports/${finalReportId}/submit`).set("Cookie", studentCookie);

    const evalRes = await request(app)
      .post(`/api/v1/faculty/final-reports/${finalReportId}/approve`)
      .set("Cookie", facultyCookie)
      .send({
        completenessScore: 5,
        technicalDepthScore: 5,
        impactScore: 5,
        documentationScore: 4,
        presentationScore: 5,
        grade: "A+",
        feedback: "Exemplary community impact and engineering rigor.",
      });
    expect(evalRes.status).toBe(200);

    // Verify complete Project lifecycle progression
    const finalProject = await Project.findById(projectId).lean();
    expect(finalProject.status).toBe("completed");
    const statuses = finalProject.lifecycleHistory.map((h) => h.status);
    expect(statuses).toEqual(
      expect.arrayContaining([
        "planning",
        "proposal_submitted",
        "proposal_approved",
        "prototype_submitted",
        "prototype_approved",
        "testing",
        "testing_approved",
        "final_report_submitted",
        "completed",
      ])
    );
  });

  it("enforces security: auth, RBAC, file validation, empty body handling, and no sensitive field leaks", async () => {
    // Unauthenticated -> 401
    const unauth = await request(app).get("/api/v1/notifications");
    expect(unauth.status).toBe(401);

    // Empty login body -> 400 (not 500)
    const emptyLogin = await request(app).post("/api/v1/users/login");
    expect(emptyLogin.status).toBe(400);

    // Cross-role RBAC -> 403
    expect((await request(app).get("/api/v1/admin/users").set("Cookie", studentCookie)).status).toBe(403);
    expect((await request(app).get("/api/v1/faculty/proposals").set("Cookie", reporterCookie)).status).toBe(403);
    expect((await request(app).get("/api/v1/students/problems").set("Cookie", facultyCookie)).status).toBe(403);

    // Unsupported file upload MIME type -> 400
    const badUpload = await request(app)
      .post("/api/v1/profile")
      .set("Cookie", outsiderCookie)
      .field("phone", "+919876543210")
      .attach("profilePhoto", Buffer.from("MZ"), { filename: "bad.exe", contentType: "application/x-msdownload" });
    expect(badUpload.status).toBe(400);

    // No password/refreshToken exposed in login or admin user details
    const loginRes = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "leader@solvesphere.test", password: "Password123" });
    expect(loginRes.body.data.user.password).toBeUndefined();
    expect(loginRes.body.data.user.refreshToken).toBeUndefined();
  });
});
