import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Profile } from "../src/models/profile.models.js";
import { FacultyProfile } from "../src/models/faculty-profile.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import { Prototype } from "../src/models/prototype.models.js";

vi.mock("../src/utils/cloudinary.js", () => ({
  uploadOnCloudinary: vi.fn().mockResolvedValue({
    secure_url: "https://res.cloudinary.com/demo/raw/upload/v12345/report.pdf",
    url: "http://res.cloudinary.com/demo/raw/upload/v12345/report.pdf",
    public_id: "demo_report_123",
    resource_type: "raw",
  }),
  deleteFromCloudinary: vi.fn().mockResolvedValue({ result: "ok" }),
}));

describe("Testing & Validation + Team Final Report + Project Lifecycle", () => {
  let studentCookie;
  let facultyCookie;
  let studentUser;
  let facultyUser;
  let team;
  let project;
  let prototype;

  beforeEach(async () => {
    studentUser = await User.create({
      fullname: "Student One",
      email: "student1@test.com",
      username: "studentone",
      password: "password123",
      role: "student",
    });

    facultyUser = await User.create({
      fullname: "Faculty Mentor",
      email: "faculty1@test.com",
      username: "facultyone",
      password: "password123",
      role: "faculty",
    });

    const studentLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "student1@test.com", password: "password123" });
    studentCookie = studentLogin.headers["set-cookie"];

    const facultyLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "faculty1@test.com", password: "password123" });
    facultyCookie = facultyLogin.headers["set-cookie"];

    team = await Team.create({
      name: "Civic Builders",
      description: "Community tech team",
      maxMembers: 5,
      leader: studentUser._id,
      teamMembers: [studentUser._id],
    });

    const facultyRoleProfile = await FacultyProfile.create({
      institution: "Tech University",
      department: "CSE",
      verificationStatus: "verified",
      isRequested: true,
      requestedBy: team._id,
      isRequestAccepted: true,
    });

    await Profile.create({
      user: facultyUser._id,
      name: facultyUser.fullname,
      phone: "+919876543210",
      profilePhoto: "https://example.com/photo.jpg",
      roleProfile: facultyRoleProfile._id,
      roleProfileModel: "FacultyProfile",
    });

    const problem = await Problem.create({
      title: "Drainage Blockage in Ward 5",
      description: ["Storm water drains overflow during rains."],
      category: "sanitation",
      problemType: "infrastructure",
      preferredCommunication: "email",
      location: { type: "Point", coordinates: [77.1, 28.7] },
      locationType: "locality",
      isPopulationAffected: true,
      approxNoPeopleAffected: 500,
      hasAffectedGroups: false,
      problemPhoto: "https://example.com/problem.jpg",
      reportedBy: studentUser._id,
      verificationStatus: "verified",
      isAdopted: true,
      adoptedBy: studentUser._id,
    });

    project = await Project.create({
      projectName: "Smart Drainage Monitor",
      objective: "Prevent residential water logging",
      expectedSolution: "IoT depth sensors with alerts",
      technologies: ["Node.js", "ESP32", "MongoDB"],
      problem: problem._id,
      team: team._id,
      createdBy: studentUser._id,
    });

    prototype = await Prototype.create({
      project: project._id,
      team: team._id,
      submittedBy: studentUser._id,
      title: "Drainage Sensor v1",
      description: "Initial working hardware and API prototype",
      version: 1,
      type: "hardware",
      completedFeatures: ["Ultrasonic depth reading", "HTTP telemetry"],
      demoUrl: "https://example.com/demo",
      testingResults: "All bench tests passed",
      testingSummary: "Prototype validated in lab conditions",
      reviewStatus: "approved",
    });
  });

  it("completes full Testing & Validation workflow (draft -> submit -> changes -> resubmit -> approve) and updates project lifecycle", async () => {
    // 1. Create draft
    const createRes = await request(app)
      .post(`/api/v1/test-reports/prototypes/${prototype._id}`)
      .set("Cookie", studentCookie)
      .send({
        title: "Field Validation Round 1",
        description: "Testing sensor accuracy in simulated drain",
        testingMethod: "Bench and field water-level calibration over 48 hours",
        testingSummary: "95% reading accuracy within 2cm tolerance",
        testCases: [
          {
            name: "Alert threshold trigger",
            expectedResult: "Triggers alert at 80cm depth",
            actualResult: "Triggered at 80cm depth",
            status: "passed",
          },
          {
            name: "Low battery warning",
            expectedResult: "Sends low battery packet",
            actualResult: "Packet delayed by 5s",
            status: "failed",
          },
        ],
        bugsFound: [
          {
            description: "Battery warning packet delayed under weak signal",
            severity: "low",
            status: "open",
          },
        ],
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.reviewStatus).toBe("draft");
    expect(createRes.body.data.totalTests).toBe(2);
    expect(createRes.body.data.passedTests).toBe(1);
    expect(createRes.body.data.failedTests).toBe(1);
    const reportId = createRes.body.data._id;

    // 2. Upload evidence
    const evidenceRes = await request(app)
      .post(`/api/v1/test-reports/${reportId}/evidence`)
      .set("Cookie", studentCookie)
      .attach("files", Buffer.from("fake pdf content"), "bench_results.pdf");

    expect(evidenceRes.status).toBe(201);
    expect(evidenceRes.body.data).toHaveLength(1);

    // 3. Submit report
    const submitRes = await request(app)
      .post(`/api/v1/test-reports/${reportId}/submit`)
      .set("Cookie", studentCookie);

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.reviewStatus).toBe("submitted");

    let updatedProject = await Project.findById(project._id);
    expect(updatedProject.status).toBe("testing");

    // 4. Faculty lists & starts review
    const listRes = await request(app)
      .get("/api/v1/faculty/test-reports")
      .set("Cookie", facultyCookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);

    const startReviewRes = await request(app)
      .patch(`/api/v1/faculty/test-reports/${reportId}/review`)
      .set("Cookie", facultyCookie);
    expect(startReviewRes.status).toBe(200);
    expect(startReviewRes.body.data.reviewStatus).toBe("under_review");

    // 5. Faculty requests changes
    const changesRes = await request(app)
      .post(`/api/v1/faculty/test-reports/${reportId}/request-changes`)
      .set("Cookie", facultyCookie)
      .send({
        testingMethodScore: 4,
        testCoverageScore: 3,
        resultAccuracyScore: 4,
        evidenceScore: 4,
        feedback: "Please resolve the low battery warning delay and re-test.",
        requiredChanges: ["Fix low battery packet delay"],
        suggestions: ["Add retry queue for MQTT"],
      });

    expect(changesRes.status).toBe(200);
    expect(changesRes.body.data.report.reviewStatus).toBe("changes_requested");
    expect(changesRes.body.data.review.round).toBe(1);

    // 6. Student checks feedback, updates, and resubmits
    const feedbackRes = await request(app)
      .get(`/api/v1/test-reports/${reportId}/feedback`)
      .set("Cookie", studentCookie);
    expect(feedbackRes.status).toBe(200);
    expect(feedbackRes.body.data.requiresChanges).toBe(true);
    expect(feedbackRes.body.data.latestReview.requiredChanges).toContain(
      "Fix low battery packet delay"
    );

    const patchRes = await request(app)
      .patch(`/api/v1/test-reports/${reportId}`)
      .set("Cookie", studentCookie)
      .send({
        testCases: [
          {
            name: "Alert threshold trigger",
            expectedResult: "Triggers alert at 80cm depth",
            actualResult: "Triggered at 80cm depth",
            status: "passed",
          },
          {
            name: "Low battery warning",
            expectedResult: "Sends low battery packet",
            actualResult: "Packet sent immediately",
            status: "passed",
          },
        ],
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.passedTests).toBe(2);

    const resubmitRes = await request(app)
      .post(`/api/v1/test-reports/${reportId}/resubmit`)
      .set("Cookie", studentCookie)
      .send({ note: "Fixed battery packet retry logic" });
    expect(resubmitRes.status).toBe(200);
    expect(resubmitRes.body.data.reviewStatus).toBe("submitted");

    // 7. Faculty approves
    const approveRes = await request(app)
      .post(`/api/v1/faculty/test-reports/${reportId}/approve`)
      .set("Cookie", facultyCookie)
      .send({
        testingMethodScore: 5,
        testCoverageScore: 5,
        resultAccuracyScore: 5,
        evidenceScore: 4,
        feedback: "All test cases now pass with solid evidence.",
      });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.report.reviewStatus).toBe("approved");
    expect(approveRes.body.data.review.round).toBe(2);

    updatedProject = await Project.findById(project._id);
    expect(updatedProject.status).toBe("testing_approved");

    // 8. History endpoints
    const studentHistoryRes = await request(app)
      .get(`/api/v1/test-reports/${reportId}/history`)
      .set("Cookie", studentCookie);
    expect(studentHistoryRes.status).toBe(200);
    expect(studentHistoryRes.body.data.reviews).toHaveLength(2);
    expect(studentHistoryRes.body.data.statusHistory.length).toBeGreaterThanOrEqual(5);

    const facultyHistoryRes = await request(app)
      .get(`/api/v1/faculty/test-reports/${reportId}/history`)
      .set("Cookie", facultyCookie);
    expect(facultyHistoryRes.status).toBe(200);
    expect(facultyHistoryRes.body.data.totalRounds).toBe(2);
  });

  it("supports Team Final Report creation, document uploads, faculty evaluation, revisions, and marks project completed", async () => {
    // 1. Create final report draft
    const createRes = await request(app)
      .post(`/api/v1/final-reports/projects/${project._id}`)
      .set("Cookie", studentCookie)
      .send({
        title: "Smart Drainage Monitor - Final Project Report",
        executiveSummary:
          "We designed, built, and field-tested a solar-powered ultrasonic drainage monitor for Ward 5.",
        objectivesAchieved: [
          "Real-time water depth telemetry",
          "Automated municipal alert pipeline",
        ],
        methodology:
          "Iterative hardware prototyping, bench calibration, and 48-hour field validation.",
        keyFindings: ["LoRaWAN signal penetrated cast-iron manhole covers up to 350m"],
        impactAnalysis: "Reduces flood response time for 500+ residents in Ward 5.",
        challengesFaced: ["Waterproof sealing of ultrasonic transducer"],
        futureScope: ["Predictive rainfall integration"],
        conclusion:
          "The system meets all reliability and accuracy targets for municipal deployment.",
        repositoryUrl: "https://github.com/example/smart-drainage",
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.reviewStatus).toBe("draft");
    const finalReportId = createRes.body.data._id;

    // 2. Upload final report document
    const docRes = await request(app)
      .post(`/api/v1/final-reports/${finalReportId}/documents`)
      .set("Cookie", studentCookie)
      .field("category", "final_report_pdf")
      .attach("files", Buffer.from("final report pdf bytes"), "final_report.pdf");

    expect(docRes.status).toBe(201);
    expect(docRes.body.data).toHaveLength(1);
    expect(docRes.body.data[0].category).toBe("final_report_pdf");

    // 3. Submit final report
    const submitRes = await request(app)
      .post(`/api/v1/final-reports/${finalReportId}/submit`)
      .set("Cookie", studentCookie);

    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.reviewStatus).toBe("submitted");

    let updatedProject = await Project.findById(project._id);
    expect(updatedProject.status).toBe("final_report_submitted");

    // 4. Faculty starts review & requests changes
    const startRes = await request(app)
      .patch(`/api/v1/faculty/final-reports/${finalReportId}/review`)
      .set("Cookie", facultyCookie);
    expect(startRes.status).toBe(200);
    expect(startRes.body.data.reviewStatus).toBe("under_review");

    const reqChangesRes = await request(app)
      .post(`/api/v1/faculty/final-reports/${finalReportId}/evaluate`)
      .set("Cookie", facultyCookie)
      .send({
        decision: "changes_requested",
        completenessScore: 4,
        technicalDepthScore: 4,
        impactScore: 4,
        documentationScore: 3,
        presentationScore: 4,
        feedback: "Please include the cost breakdown in the impact analysis.",
        requiredChanges: ["Add unit cost breakdown to impactAnalysis"],
      });

    expect(reqChangesRes.status).toBe(200);
    expect(reqChangesRes.body.data.report.reviewStatus).toBe("changes_requested");
    expect(reqChangesRes.body.data.evaluation.round).toBe(1);

    // 5. Student views evaluation, updates, and resubmits
    const evalViewRes = await request(app)
      .get(`/api/v1/final-reports/${finalReportId}/evaluation`)
      .set("Cookie", studentCookie);
    expect(evalViewRes.status).toBe(200);
    expect(evalViewRes.body.data.requiresChanges).toBe(true);

    await request(app)
      .patch(`/api/v1/final-reports/${finalReportId}`)
      .set("Cookie", studentCookie)
      .send({
        impactAnalysis:
          "Reduces flood response time for 500+ residents; unit BOM cost is INR 2,400.",
      });

    const resubmitRes = await request(app)
      .post(`/api/v1/final-reports/${finalReportId}/resubmit`)
      .set("Cookie", studentCookie)
      .send({ note: "Added unit BOM cost breakdown" });
    expect(resubmitRes.status).toBe(200);
    expect(resubmitRes.body.data.reviewStatus).toBe("submitted");

    // 6. Faculty approves final report
    const approveRes = await request(app)
      .post(`/api/v1/faculty/final-reports/${finalReportId}/evaluate`)
      .set("Cookie", facultyCookie)
      .send({
        decision: "approved",
        completenessScore: 5,
        technicalDepthScore: 5,
        impactScore: 5,
        documentationScore: 4,
        presentationScore: 5,
        feedback: "Excellent final report and thorough validation.",
      });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.report.reviewStatus).toBe("approved");
    expect(approveRes.body.data.report.finalGrade).toBe("A+");
    expect(approveRes.body.data.report.finalScore).toBe(4.8);
    expect(approveRes.body.data.evaluation.round).toBe(2);

    // 7. Project lifecycle is now completed with completedAt set
    updatedProject = await Project.findById(project._id);
    expect(updatedProject.status).toBe("completed");
    expect(updatedProject.completedAt).toBeDefined();
    expect(updatedProject.lifecycleHistory.map((h) => h.status)).toEqual(
      expect.arrayContaining(["planning", "final_report_submitted", "completed"])
    );

    // 8. Faculty evaluation history
    const historyRes = await request(app)
      .get(`/api/v1/faculty/final-reports/${finalReportId}/history`)
      .set("Cookie", facultyCookie);
    expect(historyRes.status).toBe(200);
    expect(historyRes.body.data.totalRounds).toBe(2);
    expect(historyRes.body.data.finalGrade).toBe("A+");
  });
});
