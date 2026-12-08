import { describe, it, expect, vi, beforeEach } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Profile } from "../src/models/profile.models.js";
import { FacultyProfile } from "../src/models/faculty-profile.models.js";
import { Team } from "../src/models/team-models.js";
import { Problem } from "../src/models/problem.models.js";
import { Project } from "../src/models/project.models.js";
import * as mailUtils from "../src/utils/mail.js";

vi.mock("../src/utils/mail.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    sendEventMail: vi.fn().mockResolvedValue({ messageId: "mock-msg-id" }),
  };
});

describe("Proposal, Mentorship & Notifications Workflows", () => {
  let studentCookie;
  let facultyCookie;
  let studentUser;
  let facultyUser;
  let facultyRoleProfile;
  let team;
  let project;

  beforeEach(async () => {
    vi.clearAllMocks();

    studentUser = await User.create({
      fullname: "Student Leader",
      email: "leader@test.com",
      username: "studentleader",
      password: "password123",
      role: "student",
    });

    facultyUser = await User.create({
      fullname: "Dr. Faculty Mentor",
      email: "mentor@test.com",
      username: "facultymentor",
      password: "password123",
      role: "faculty",
    });

    const studentLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "leader@test.com", password: "password123" });
    studentCookie = studentLogin.headers["set-cookie"];

    const facultyLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "mentor@test.com", password: "password123" });
    facultyCookie = facultyLogin.headers["set-cookie"];

    team = await Team.create({
      name: "Green Innovators",
      description: "Clean water engineering team",
      maxMembers: 5,
      leader: studentUser._id,
      teamMembers: [studentUser._id],
    });

    facultyRoleProfile = await FacultyProfile.create({
      institution: "Tech University",
      department: "CSE",
      designation: "Professor",
      expertise: ["IoT", "Water", "Sensors"],
      verificationStatus: "verified",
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
      title: "Water Quality Issue in Ward 2",
      description: ["Contaminated water supply in local ward."],
      category: "water",
      problemType: "infrastructure",
      preferredCommunication: "email",
      location: { type: "Point", coordinates: [77.2, 28.6] },
      locationType: "locality",
      isPopulationAffected: true,
      approxNoPeopleAffected: 300,
      hasAffectedGroups: false,
      problemPhoto: "https://example.com/water.jpg",
      reportedBy: studentUser._id,
      verificationStatus: "verified",
      isAdopted: true,
      adoptedBy: studentUser._id,
    });

    project = await Project.create({
      projectName: "Water Sensor Grid",
      objective: "Monitor TDS and turbidity in real time",
      expectedSolution: "IoT sensor mesh with alerts",
      technologies: ["IoT", "Node.js", "MongoDB"],
      problem: problem._id,
      team: team._id,
      createdBy: studentUser._id,
    });
  });

  it("completes student-faculty mentorship request, cancellation, acceptance, and notifications", async () => {
    // 1. Find mentors & view profile
    const findRes = await request(app)
      .get(`/api/v1/students/teams/${team._id}/mentors`)
      .set("Cookie", studentCookie);
    expect(findRes.status).toBe(200);
    expect(findRes.body.data.mentors).toHaveLength(1);

    const viewRes = await request(app)
      .get(`/api/v1/students/mentors/${facultyRoleProfile._id}`)
      .set("Cookie", studentCookie);
    expect(viewRes.status).toBe(200);
    expect(viewRes.body.data.department).toBe("CSE");

    // 2. Send mentor request -> faculty receives in-app notification + email
    const reqRes = await request(app)
      .post(`/api/v1/students/teams/${team._id}/mentors/${facultyRoleProfile._id}/request`)
      .set("Cookie", studentCookie);
    expect(reqRes.status).toBe(201);
    expect(mailUtils.sendEventMail).toHaveBeenCalledTimes(1);

    // 3. Cancel mentor request -> faculty receives cancellation notification
    const cancelRes = await request(app)
      .delete(`/api/v1/students/teams/${team._id}/mentors/${facultyRoleProfile._id}/request`)
      .set("Cookie", studentCookie);
    expect(cancelRes.status).toBe(200);

    // 4. Re-send and faculty accepts
    await request(app)
      .post(`/api/v1/students/teams/${team._id}/mentors/${facultyRoleProfile._id}/request`)
      .set("Cookie", studentCookie);

    const facRequestsRes = await request(app)
      .get("/api/v1/faculty/mentorship-requests")
      .set("Cookie", facultyCookie);
    expect(facRequestsRes.status).toBe(200);
    expect(facRequestsRes.body.data.requests).toHaveLength(1);
    expect(facRequestsRes.body.data.requests[0].status).toBe("pending");

    const acceptRes = await request(app)
      .patch("/api/v1/faculty/mentorship-requests/accept")
      .set("Cookie", facultyCookie);
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.isRequestAccepted).toBe(true);

    // 5. Student checks team mentor status & notifications
    const mentorStatusRes = await request(app)
      .get(`/api/v1/students/teams/${team._id}/mentor`)
      .set("Cookie", studentCookie);
    expect(mentorStatusRes.status).toBe(200);
    expect(mentorStatusRes.body.data.status).toBe("accepted");

    const studentNotifs = await request(app)
      .get("/api/v1/notifications")
      .set("Cookie", studentCookie);
    expect(studentNotifs.status).toBe(200);
    expect(studentNotifs.body.data.unreadCount).toBe(1);
    expect(studentNotifs.body.data.notifications[0].type).toBe("mentorship_accepted");
  });

  it("completes proposal submission, revision suggestions, resubmission, approval, and notification management", async () => {
    // Establish accepted mentorship first
    await FacultyProfile.findByIdAndUpdate(facultyRoleProfile._id, {
      isRequested: true,
      requestedBy: team._id,
      isRequestAccepted: true,
    });

    // 1. Create proposal draft
    const createRes = await request(app)
      .post("/api/v1/proposals")
      .set("Cookie", studentCookie)
      .send({
        projectId: project._id.toString(),
        title: "Water Sensor Grid Proposal",
        description: "IoT monitoring for Ward 2",
        peopleAffected: 300,
        solutionDescription: "Deploy TDS and turbidity probes across Ward 2 tanks.",
        howItWorks: "ESP32 reads sensor voltage every 15 minutes and pushes via MQTT.",
        keyFeatures: ["Real-time dashboard", "Threshold SMS alerts"],
      });

    expect(createRes.status).toBe(201);
    expect(createRes.body.data.status).toBe("draft");
    const proposalId = createRes.body.data._id;

    // 2. Submit proposal -> project lifecycle updates & faculty notified
    const submitRes = await request(app)
      .post(`/api/v1/proposals/${proposalId}/submit`)
      .set("Cookie", studentCookie);
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.status).toBe("submitted");

    let updatedProject = await Project.findById(project._id);
    expect(updatedProject.status).toBe("proposal_submitted");

    // 3. Faculty lists proposals, starts review, suggests changes
    const facListRes = await request(app)
      .get("/api/v1/faculty/proposals")
      .set("Cookie", facultyCookie);
    expect(facListRes.status).toBe(200);
    expect(facListRes.body.data).toHaveLength(1);

    const reviewRes = await request(app)
      .patch(`/api/v1/faculty/proposals/${proposalId}/review`)
      .set("Cookie", facultyCookie);
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.data.status).toBe("under_review");

    const suggestRes = await request(app)
      .post(`/api/v1/faculty/proposals/${proposalId}/suggestions`)
      .set("Cookie", facultyCookie)
      .send({
        suggestions: [
          { section: "budget", message: "Include sensor calibration cost in budget." },
        ],
      });
    expect(suggestRes.status).toBe(200);
    expect(suggestRes.body.data.status).toBe("needs_revision");
    const suggestionId = suggestRes.body.data.suggestions[0]._id;

    // 4. Student updates proposal, resolves suggestion, and resubmits
    const patchRes = await request(app)
      .patch(`/api/v1/proposals/${proposalId}`)
      .set("Cookie", studentCookie)
      .send({
        budget: { estimatedCost: 15000, currency: "INR" },
      });
    expect(patchRes.status).toBe(200);

    const resolveRes = await request(app)
      .patch(`/api/v1/proposals/${proposalId}/suggestions/${suggestionId}/resolve`)
      .set("Cookie", studentCookie);
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.suggestions[0].isResolved).toBe(true);

    const resubmitRes = await request(app)
      .post(`/api/v1/proposals/${proposalId}/resubmit`)
      .set("Cookie", studentCookie)
      .send({ note: "Added calibration budget" });
    expect(resubmitRes.status).toBe(200);
    expect(resubmitRes.body.data.status).toBe("submitted");

    // 5. Faculty approves proposal -> project lifecycle updates to proposal_approved
    const acceptRes = await request(app)
      .patch(`/api/v1/faculty/proposals/${proposalId}/accept`)
      .set("Cookie", facultyCookie);
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.body.data.status).toBe("approved");

    updatedProject = await Project.findById(project._id);
    expect(updatedProject.status).toBe("proposal_approved");

    // 6. Verify notifications + mark read + read-all + delete
    const unreadRes = await request(app)
      .get("/api/v1/notifications/unread-count")
      .set("Cookie", studentCookie);
    expect(unreadRes.status).toBe(200);
    expect(unreadRes.body.data.unreadCount).toBe(2); // changes_requested + approved

    const listNotifRes = await request(app)
      .get("/api/v1/notifications?unreadOnly=true")
      .set("Cookie", studentCookie);
    const firstNotifId = listNotifRes.body.data.notifications[0]._id;

    const markOneRes = await request(app)
      .patch(`/api/v1/notifications/${firstNotifId}/read`)
      .set("Cookie", studentCookie);
    expect(markOneRes.status).toBe(200);
    expect(markOneRes.body.data.isRead).toBe(true);

    const markAllRes = await request(app)
      .patch("/api/v1/notifications/read-all")
      .set("Cookie", studentCookie);
    expect(markAllRes.status).toBe(200);
    expect(markAllRes.body.data.modifiedCount).toBe(1);

    const deleteNotifRes = await request(app)
      .delete(`/api/v1/notifications/${firstNotifId}`)
      .set("Cookie", studentCookie);
    expect(deleteNotifRes.status).toBe(200);

    expect(mailUtils.sendEventMail).toHaveBeenCalled();
  });

  it("supports mentored team lookup, ending mentorship, proposal rejection lifecycle, and accurate emailSent tracking", async () => {
    // Establish accepted mentorship
    await FacultyProfile.findByIdAndUpdate(facultyRoleProfile._id, {
      isRequested: true,
      requestedBy: team._id,
      isRequestAccepted: true,
    });

    // 1. findMentor exposes isAvailableForMentoring
    const findRes = await request(app)
      .get(`/api/v1/students/teams/${team._id}/mentors`)
      .set("Cookie", studentCookie);
    expect(findRes.status).toBe(200);
    expect(findRes.body.data.mentors[0].isAvailableForMentoring).toBe(false);

    // 2. Faculty fetches mentored team & projects
    const mentoredTeamRes = await request(app)
      .get("/api/v1/faculty/mentorship")
      .set("Cookie", facultyCookie);
    expect(mentoredTeamRes.status).toBe(200);
    expect(mentoredTeamRes.body.data.team._id).toBe(team._id.toString());
    expect(mentoredTeamRes.body.data.projects).toHaveLength(1);

    // 3. Create & submit proposal, then test authorization on getProposal and faculty proposal details
    const createRes = await request(app)
      .post("/api/v1/proposals")
      .set("Cookie", studentCookie)
      .send({
        projectId: project._id.toString(),
        title: "Water Sensor Grid v2",
        peopleAffected: 300,
        solutionDescription: "Deploy TDS and turbidity probes across Ward 2 tanks.",
        howItWorks: "ESP32 reads sensor voltage every 15 minutes and pushes via MQTT.",
      });
    const proposalId = createRes.body.data._id;

    await request(app)
      .post(`/api/v1/proposals/${proposalId}/submit`)
      .set("Cookie", studentCookie);

    const facDetailRes = await request(app)
      .get(`/api/v1/faculty/proposals/${proposalId}`)
      .set("Cookie", facultyCookie);
    expect(facDetailRes.status).toBe(200);
    expect(facDetailRes.body.data.title).toBe("Water Sensor Grid v2");

    // Unauthorized user cannot view proposal
    await User.create({
      fullname: "Outsider Student",
      email: "outsider@test.com",
      username: "outsider",
      password: "password123",
      role: "student",
    });
    const outsiderLogin = await request(app)
      .post("/api/v1/users/login")
      .send({ email: "outsider@test.com", password: "password123" });
    const outsiderRes = await request(app)
      .get(`/api/v1/proposals/${proposalId}`)
      .set("Cookie", outsiderLogin.headers["set-cookie"]);
    expect(outsiderRes.status).toBe(403);

    // 4. Reject proposal when email fails -> emailSent should be false, project status -> on_hold
    mailUtils.sendEventMail.mockRejectedValueOnce(new Error("SMTP down"));
    const rejectRes = await request(app)
      .patch(`/api/v1/faculty/proposals/${proposalId}/reject`)
      .set("Cookie", facultyCookie)
      .send({ rejectionReason: "Insufficient sensor calibration plan" });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.data.status).toBe("rejected");

    const updatedProject = await Project.findById(project._id);
    expect(updatedProject.status).toBe("on_hold");

    const notifsAfterReject = await request(app)
      .get("/api/v1/notifications")
      .set("Cookie", studentCookie);
    const rejectNotif = notifsAfterReject.body.data.notifications.find(
      (n) => n.type === "proposal_rejected"
    );
    expect(rejectNotif).toBeTruthy();
    expect(rejectNotif.emailSent).toBe(false);

    // 5. Faculty ends mentorship -> team notified & mentor status becomes none
    const endRes = await request(app)
      .delete("/api/v1/faculty/mentorship")
      .set("Cookie", facultyCookie);
    expect(endRes.status).toBe(200);

    const mentorStatusRes = await request(app)
      .get(`/api/v1/students/teams/${team._id}/mentor`)
      .set("Cookie", studentCookie);
    expect(mentorStatusRes.status).toBe(200);
    expect(mentorStatusRes.body.data.status).toBe("none");
  });
});
