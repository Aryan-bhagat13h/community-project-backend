import { describe, it, expect } from "vitest";
import request from "supertest";
import { app } from "../src/app.js";
import { User } from "../src/models/user.models.js";
import { Team } from "../src/models/team-models.js";
import { JoinRequest } from "../src/models/join-request.model.js";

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

describe("Team Invitations, Requests & Add Button", () => {
  it("sends an invitation instead of directly adding a user, supports cancel, duplicate 409, and accept", async () => {
    const { user: leader, cookie: leaderCookie } = await createAndLoginUser({
      username: "ti_leader",
      email: "ti_leader@test.com",
      fullname: "Team Leader",
    });
    const { user: stu1, cookie: stu1Cookie } = await createAndLoginUser({
      username: "ti_stu1",
      email: "ti_stu1@test.com",
      fullname: "Invited Student",
    });
    const { user: stu2, cookie: stu2Cookie } = await createAndLoginUser({
      username: "ti_stu2",
      email: "ti_stu2@test.com",
      fullname: "Second Student",
    });

    const team = await Team.create({
      name: "Invite Verify Team",
      leader: leader._id,
      teamMembers: [leader._id],
      maxMembers: 4,
    });

    // 1. POST /:teamId/members sends an invitation, NOT a direct add
    const inviteRes = await request(app)
      .post(`/api/v1/teams/${team._id}/members`)
      .set("Cookie", leaderCookie)
      .send({ userIds: [String(stu1._id)] });
    expect(inviteRes.status).toBe(201);
    expect(inviteRes.body.data.invitedCount).toBe(1);

    const teamAfterInvite = await Team.findById(team._id).lean();
    expect(teamAfterInvite.teamMembers.map(String)).not.toContain(String(stu1._id));

    // 2. Duplicate pending invitation returns 409
    const dupRes = await request(app)
      .post(`/api/v1/teams/${team._id}/members`)
      .set("Cookie", leaderCookie)
      .send({ userIds: [String(stu1._id)] });
    expect(dupRes.status).toBe(409);

    // 3. Leader sees sent invitation
    const sentRes = await request(app)
      .get(`/api/v1/teams/${team._id}/invitations`)
      .set("Cookie", leaderCookie);
    expect(sentRes.status).toBe(200);
    expect(sentRes.body.data).toHaveLength(1);
    const invId = sentRes.body.data[0]._id;

    // 4. Invited student sees it in /invitations/my
    const myInvRes = await request(app)
      .get("/api/v1/teams/invitations/my")
      .set("Cookie", stu1Cookie);
    expect(myInvRes.status).toBe(200);
    expect(myInvRes.body.data.invitations).toHaveLength(1);

    // 5. Invited student accepts -> now added to team
    const acceptRes = await request(app)
      .patch(`/api/v1/teams/invitations/${invId}/accept`)
      .set("Cookie", stu1Cookie);
    expect(acceptRes.status).toBe(200);

    const teamAfterAccept = await Team.findById(team._id).lean();
    expect(teamAfterAccept.teamMembers.map(String)).toContain(String(stu1._id));

    // 6. Invite stu2 and leader cancels it
    const invite2Res = await request(app)
      .post(`/api/v1/teams/${team._id}/members`)
      .set("Cookie", leaderCookie)
      .send({ userIds: [stu2.username] });
    expect(invite2Res.status).toBe(201);
    const inv2Id = invite2Res.body.data.invitations[0]._id;

    const cancelRes = await request(app)
      .delete(`/api/v1/teams/${team._id}/invitations/${inv2Id}`)
      .set("Cookie", leaderCookie);
    expect(cancelRes.status).toBe(200);

    const remainingInv = await JoinRequest.findById(inv2Id).lean();
    expect(remainingInv).toBeNull();

    // 7. stu2 sends join request, leader invites stu2 -> auto-accepted cleanly
    const jrRes = await request(app)
      .post(`/api/v1/teams/${team._id}/requests`)
      .set("Cookie", stu2Cookie)
      .send({ message: "I want to join!" });
    expect(jrRes.status).toBe(201);

    const mutualRes = await request(app)
      .post(`/api/v1/teams/${team._id}/members`)
      .set("Cookie", leaderCookie)
      .send({ userIds: [stu2.email] });
    expect(mutualRes.status).toBe(201);
    expect(mutualRes.body.data.autoAcceptedCount).toBe(1);

    const teamFinal = await Team.findById(team._id).lean();
    expect(teamFinal.teamMembers.map(String)).toContain(String(stu2._id));
  });
});
