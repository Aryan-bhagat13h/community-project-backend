import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Profile } from "../src/models/profile.models.js";
import { AdminProfile } from "../src/models/admin-profile.models.js";
import { FacultyProfile } from "../src/models/faculty-profile.models.js";
import { ReporterProfile } from "../src/models/reporter-profile.models.js";
import { Problem } from "../src/models/problem.models.js";
import { Team } from "../src/models/team-models.js";
import { Project } from "../src/models/project.models.js";
import { AuditLog } from "../src/models/audit-log.models.js";

vi.mock("../src/utils/mail.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sendEventMail: vi.fn().mockResolvedValue({ messageId: "mock-msg-id" }),
  };
});

describe("Admin Platform, Analytics, Audit Logs & Permissions", () => {
  let adminCookie;
  let studentCookie;
  let adminUser;
  let studentUser;
  let facultyUser;
  let reporterUser;
  let facultyProfile;
  let reporterProfile;
  let problem;
  let team;
  let project;

  beforeEach(async () => {
    vi.clearAllMocks();

    adminUser = await User.create({
      fullname: "Platform Admin",
      email: "admin@test.com",
      username: "platformadmin",
      password: "password123",
      role: "admin",
    });

    const adminRoleProfile = await AdminProfile.create({
      adminType: "super_admin",
      department: "Platform",
    });
    await Profile.create({
      user: adminUser._id,
      name: adminUser.fullname,
      phone: "+919800000001",
      profilePhoto: "https://example.com/a.jpg",
      roleProfile: adminRoleProfile._id,
      roleProfileModel: "AdminProfile",
    });

    studentUser = await User.create({
      fullname: "Student One",
      email: "student1@test.com",
      username: "studentone",
      password: "password123",
      role: "student",
    });

    facultyUser = await User.create({
      fullname: "Faculty Pending",
      email: "fac@test.com",
      username: "facpending",
      password: "password123",
      role: "faculty",
    });
    facultyProfile = await FacultyProfile.create({
      institution: "State Tech",
      department: "ECE",
      verificationStatus: "pending",
    });
    await Profile.create({
      user: facultyUser._id,
      name: facultyUser.fullname,
      phone: "+919800000002",
      profilePhoto: "https://example.com/f.jpg",
      roleProfile: facultyProfile._id,
      roleProfileModel: "FacultyProfile",
    });

    reporterUser = await User.create({
      fullname: "Reporter Pending",
      email: "rep@test.com",
      username: "reppending",
      password: "password123",
      role: "reporter",
    });
    reporterProfile = await ReporterProfile.create({
      reporterType: "citizen",
      verificationStatus: "pending",
    });
    await Profile.create({
      user: reporterUser._id,
      name: reporterUser.fullname,
      phone: "+919800000003",
      profilePhoto: "https://example.com/r.jpg",
      roleProfile: reporterProfile._id,
      roleProfileModel: "ReporterProfile",
    });

    const adminLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "admin@test.com", password: "password123" });
    adminCookie = adminLogin.headers["set-cookie"];

    const studentLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "student1@test.com", password: "password123" });
    studentCookie = studentLogin.headers["set-cookie"];

    problem = await Problem.create({
      title: "Broken Streetlights on Main Ave",
      description: ["Streetlights have been out for 2 weeks."],
      category: "infrastructure",
      problemType: "infrastructure",
      preferredCommunication: "email",
      location: { type: "Point", coordinates: [77.2, 28.6] },
      locationType: "locality",
      isPopulationAffected: true,
      approxNoPeopleAffected: 150,
      hasAffectedGroups: false,
      problemPhoto: "https://example.com/light.jpg",
      reportedBy: reporterUser._id,
      verificationStatus: "pending",
    });

    team = await Team.create({
      name: "Civic Builders",
      description: "Infrastructure team",
      maxMembers: 5,
      leader: studentUser._id,
      teamMembers: [studentUser._id],
    });

    project = await Project.create({
      projectName: "Smart Streetlight Controller",
      objective: "Automate fault detection",
      expectedSolution: "IoT relay monitor",
      technologies: ["IoT", "Node.js"],
      problem: problem._id,
      team: team._id,
      createdBy: studentUser._id,
    });
  });

  it("enforces admin role permissions on admin endpoints", async () => {
    const res = await request(app)
      .get("/api/v1/admin/dashboard/stats")
      .set("Cookie", studentCookie);
    expect(res.status).toBe(403);
  });

  it("completes user management, faculty/reporter verification, project oversight, and immutability of audit logs", async () => {
    // 1. List & inspect users
    const usersRes = await request(app)
      .get("/api/v1/admin/users?role=student")
      .set("Cookie", adminCookie);
    expect(usersRes.status).toBe(200);
    expect(usersRes.body.data.users).toHaveLength(1);

    const detailRes = await request(app)
      .get(`/api/v1/admin/users/${facultyUser._id}`)
      .set("Cookie", adminCookie);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.profile.roleProfile.department).toBe("ECE");

    // 2. Verify faculty & reporter profiles (notifies + logs)
    const pendingFacRes = await request(app)
      .get("/api/v1/admin/verifications/faculty?verificationStatus=pending")
      .set("Cookie", adminCookie);
    expect(pendingFacRes.status).toBe(200);
    expect(pendingFacRes.body.data.profiles).toHaveLength(1);

    const verifyFacRes = await request(app)
      .patch(`/api/v1/admin/verifications/faculty/${facultyProfile._id}`)
      .set("Cookie", adminCookie)
      .send({ verificationStatus: "verified", note: "Credentials checked" });
    expect(verifyFacRes.status).toBe(200);
    expect(verifyFacRes.body.data.verificationStatus).toBe("verified");

    const verifyRepRes = await request(app)
      .patch(`/api/v1/admin/verifications/reporters/${reporterProfile._id}`)
      .set("Cookie", adminCookie)
      .send({ verificationStatus: "verified" });
    expect(verifyRepRes.status).toBe(200);
    expect(verifyRepRes.body.data.verificationStatus).toBe("verified");

    // 3. Moderate problem & update project status
    const probRes = await request(app)
      .patch(`/api/v1/admin/problems/${problem._id}/status`)
      .set("Cookie", adminCookie)
      .send({ verificationStatus: "verified" });
    expect(probRes.status).toBe(200);

    const projRes = await request(app)
      .patch(`/api/v1/admin/projects/${project._id}/status`)
      .set("Cookie", adminCookie)
      .send({ status: "in_progress", note: "Approved for execution" });
    expect(projRes.status).toBe(200);
    expect(projRes.body.data.status).toBe("in_progress");

    // 4. Deactivate student -> blocks authenticated requests & login
    const deactivateRes = await request(app)
      .patch(`/api/v1/admin/users/${studentUser._id}/status`)
      .set("Cookie", adminCookie)
      .send({ isActive: false, reason: "Policy review" });
    expect(deactivateRes.status).toBe(200);

    const blockedReq = await request(app)
      .get("/api/v1/notifications")
      .set("Cookie", studentCookie);
    expect(blockedReq.status).toBe(403);

    const blockedLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "student1@test.com", password: "password123" });
    expect(blockedLogin.status).toBe(403);

    // 5. Audit logs & activity history + immutability
    const auditRes = await request(app)
      .get("/api/v1/admin/audit-logs")
      .set("Cookie", adminCookie);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.logs.length).toBeGreaterThanOrEqual(5);

    const activityRes = await request(app)
      .get("/api/v1/admin/activity")
      .set("Cookie", adminCookie);
    expect(activityRes.status).toBe(200);
    expect(activityRes.body.data.activities.length).toBeGreaterThanOrEqual(5);

    const firstLogId = auditRes.body.data.logs[0]._id;
    await expect(
      AuditLog.findOneAndUpdate({ _id: firstLogId }, { $set: { summary: "tampered" } })
    ).rejects.toThrow("Audit log entries are immutable");
  });

  it("returns dashboard statistics, analytics trends, and mounted prototype admin endpoints", async () => {
    const statsRes = await request(app)
      .get("/api/v1/admin/dashboard/stats")
      .set("Cookie", adminCookie);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.data.users.total).toBe(4);
    expect(statsRes.body.data.problems.total).toBe(1);
    expect(statsRes.body.data.projects.total).toBe(1);
    expect(statsRes.body.data.teams.total).toBe(1);

    const analyticsRes = await request(app)
      .get("/api/v1/admin/dashboard/analytics?days=7")
      .set("Cookie", adminCookie);
    expect(analyticsRes.status).toBe(200);
    expect(analyticsRes.body.data.windowDays).toBe(7);
    expect(analyticsRes.body.data.trends.problemsReported.length).toBeGreaterThanOrEqual(1);

    // Verify prototype admin routes are mounted and reachable
    const protoStatsRes = await request(app)
      .get("/api/v1/admin/prototypes/statistics")
      .set("Cookie", adminCookie);
    expect(protoStatsRes.status).toBe(200);
  });
});
