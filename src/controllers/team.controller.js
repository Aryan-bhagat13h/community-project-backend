import mongoose from "mongoose";
import { asyncHandler } from '../utils/async-handler.js';
import { Team } from '../models/team-models.js';
import { User } from '../models/user.models.js';
import { Profile } from '../models/profile.models.js';
import { StudentProfile } from '../models/student-profile.models.js';
import { ROLE_PROFILE_MODEL } from '../models/role-profile.models.js';
import { JoinRequest } from '../models/join-request.model.js';
import { ApiError } from '../utils/api-error.js';
import { ApiResponse } from '../utils/api-response.js';
import { notifyUsers } from '../utils/notification.service.js';

const createTeam = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { name, description, maxMembers } = req.body ?? {};

  if (!name || typeof name !== "string" || name.trim() === "") {
    throw new ApiError(400, "Team name is required");
  }

  const limit = maxMembers === undefined ? 5 : Number(maxMembers);
  if (!Number.isInteger(limit) || limit < 2 || limit > 8) {
    throw new ApiError(400, "maxMembers must be a whole number between 2 and 8");
  }

  const team = await Team.create({
    name: name.trim(),
    description: description ? String(description).trim() : "",
    maxMembers: limit,
    leader: req.user._id,
    teamMembers: [req.user._id],
  });

  if (!team) {
    throw new ApiError(500, "Error occurred while creating team");
  }

  return res
    .status(201)
    .json(new ApiResponse(201, team, "Team created successfully"));
});

const addMembers = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId)) {
    throw new ApiError(400, "Invalid team id");
  }

  const { userIds, identifiers, message } = req.body ?? {};
  const rawInputs = Array.isArray(userIds)
    ? userIds
    : Array.isArray(identifiers)
      ? identifiers
      : typeof req.body?.identifier === "string"
        ? [req.body.identifier]
        : [];

  const cleanedInputs = rawInputs.map((v) => String(v || "").trim()).filter(Boolean);
  if (cleanedInputs.length === 0) {
    throw new ApiError(400, "Provide a valid User ID, username, or email to invite");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id });
  if (!team) {
    throw new ApiError(404, "Team not found or only the team leader can invite members");
  }

  const resolvedUsers = [];
  for (const raw of cleanedInputs) {
    let matchedUser = null;
    if (mongoose.Types.ObjectId.isValid(raw)) {
      matchedUser = await User.findOne({ _id: raw, isActive: { $ne: false } })
        .select("_id role fullname username")
        .lean();
    } else {
      const normalized = raw.replace(/^@/, "").toLowerCase();
      matchedUser = await User.findOne({
        $or: [{ username: normalized }, { email: normalized }],
        isActive: { $ne: false },
      })
        .select("_id role fullname username")
        .lean();
    }

    if (!matchedUser) {
      throw new ApiError(404, `No active user found matching "${raw}"`);
    }
    if (matchedUser.role !== "student") {
      throw new ApiError(400, "Only student accounts can be invited to a team");
    }
    resolvedUsers.push(matchedUser);
  }

  const existing = new Set(team.teamMembers.map(String));
  const uniqueTargets = [];
  const seenTargetIds = new Set();
  for (const u of resolvedUsers) {
    const uid = String(u._id);
    if (!existing.has(uid) && !seenTargetIds.has(uid)) {
      seenTargetIds.add(uid);
      uniqueTargets.push(u);
    }
  }

  if (uniqueTargets.length === 0) {
    throw new ApiError(409, "All selected users are already team members");
  }

  const slotsLeft = team.maxMembers - team.teamMembers.length;
  if (slotsLeft <= 0) {
    throw new ApiError(409, "This team is already full");
  }
  if (uniqueTargets.length > slotsLeft) {
    throw new ApiError(409, `Only ${slotsLeft} slot(s) left in this team`);
  }

  const createdInvitations = [];
  const autoAcceptedUsers = [];
  const alreadyInvited = [];

  for (const target of uniqueTargets) {
    // If the student already sent a pending join request to this team, accept it directly
    const existingJoinReq = await JoinRequest.findOne({
      team: team._id,
      user: target._id,
      type: { $ne: "invitation" },
      status: "pending",
    });

    if (existingJoinReq) {
      const updatedTeam = await Team.findOneAndUpdate(
        {
          _id: team._id,
          teamMembers: { $ne: target._id },
          $expr: { $lt: [{ $size: "$teamMembers" }, "$maxMembers"] },
        },
        { $addToSet: { teamMembers: target._id } },
        { new: true }
      );
      if (updatedTeam) {
        existingJoinReq.status = "accepted";
        existingJoinReq.respondedAt = new Date();
        await existingJoinReq.save();
        autoAcceptedUsers.push(target);
        await notifyUsers({
          recipientIds: [target._id],
          senderId: req.user._id,
          type: "general",
          title: "Team Join Request Accepted",
          message: `Your request to join team "${team.name}" was accepted by ${req.user.fullname || req.user.username || "the team leader"}.`,
          relatedModel: "Team",
          relatedId: team._id,
        }).catch(() => {});
      }
      continue;
    }

    const existingInvite = await JoinRequest.findOne({
      team: team._id,
      user: target._id,
      type: "invitation",
      status: "pending",
    }).lean();

    if (existingInvite) {
      alreadyInvited.push(target.fullname || target.username || String(target._id));
      continue;
    }

    const invite = await JoinRequest.create({
      team: team._id,
      user: target._id,
      type: "invitation",
      invitedBy: req.user._id,
      message:
        typeof message === "string" && message.trim()
          ? message.trim().slice(0, 300)
          : `${req.user.fullname || req.user.username || "Team leader"} invited you to join "${team.name}".`,
    });
    createdInvitations.push(invite);

    await notifyUsers({
      recipientIds: [target._id],
      senderId: req.user._id,
      type: "general",
      title: "Team Invitation",
      message: `${req.user.fullname || req.user.username || "A team leader"} invited you to join team "${team.name}".`,
      relatedModel: "Team",
      relatedId: team._id,
      sendEmail: true,
      emailSubject: `Invitation to join team ${team.name}`,
    }).catch(() => {});
  }

  if (
    createdInvitations.length === 0 &&
    autoAcceptedUsers.length === 0 &&
    alreadyInvited.length > 0
  ) {
    throw new ApiError(409, "A pending invitation has already been sent to this student");
  }

  const parts = [];
  if (createdInvitations.length > 0) {
    parts.push(`Invitation sent to ${createdInvitations.length} student(s)`);
  }
  if (autoAcceptedUsers.length > 0) {
    parts.push(`${autoAcceptedUsers.length} pending join request(s) accepted`);
  }
  if (alreadyInvited.length > 0) {
    parts.push(`${alreadyInvited.length} already had pending invitations`);
  }

  return res.status(201).json(
    new ApiResponse(
      201,
      {
        invitations: createdInvitations,
        invitedCount: createdInvitations.length,
        autoAcceptedCount: autoAcceptedUsers.length,
        alreadyInvited,
      },
      parts.join(". ") || "Invitation processed"
    )
  );
});

const getTeamRequests = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId)) {
    throw new ApiError(400, "Invalid team id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const requests = await JoinRequest.find({
    team: teamId,
    status: "pending",
    type: { $ne: "invitation" },
  })
    .populate("user", "username fullname email")
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, requests, "Join requests fetched successfully"));
});

const getTeamInvitations = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId)) {
    throw new ApiError(400, "Invalid team id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const invitations = await JoinRequest.find({
    team: teamId,
    type: "invitation",
    status: "pending",
  })
    .populate("user", "username fullname email")
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, invitations, "Team invitations fetched successfully"));
});

const cancelTeamInvitation = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId, invitationId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId) || !mongoose.Types.ObjectId.isValid(invitationId)) {
    throw new ApiError(400, "Invalid team or invitation id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const deleted = await JoinRequest.findOneAndDelete({
    _id: invitationId,
    team: teamId,
    type: "invitation",
    status: "pending",
  });
  if (!deleted) {
    throw new ApiError(404, "Pending invitation not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { invitationId }, "Team invitation cancelled"));
});

const getMyInvitationsAndRequests = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const [invitations, sentRequests] = await Promise.all([
    JoinRequest.find({
      user: req.user._id,
      type: "invitation",
      status: "pending",
    })
      .populate({
        path: "team",
        select: "name description maxMembers leader teamMembers",
        populate: { path: "leader", select: "fullname username email" },
      })
      .populate("invitedBy", "fullname username email")
      .sort({ createdAt: -1 })
      .lean(),
    JoinRequest.find({
      user: req.user._id,
      type: { $ne: "invitation" },
      status: "pending",
    })
      .populate({
        path: "team",
        select: "name description maxMembers leader",
        populate: { path: "leader", select: "fullname username" },
      })
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  return res.status(200).json(
    new ApiResponse(
      200,
      { invitations, sentRequests },
      "Team invitations and requests fetched successfully"
    )
  );
});

const acceptTeamInvitation = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { invitationId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(invitationId)) {
    throw new ApiError(400, "Invalid invitation id");
  }

  const invite = await JoinRequest.findOneAndUpdate(
    {
      _id: invitationId,
      user: req.user._id,
      type: "invitation",
      status: "pending",
    },
    { $set: { status: "accepted", respondedAt: new Date() } },
    { new: true }
  );

  if (!invite) {
    throw new ApiError(404, "Pending invitation not found");
  }

  const undoAccept = () =>
    JoinRequest.findByIdAndUpdate(invite._id, {
      $set: { status: "pending" },
      $unset: { respondedAt: 1 },
    }).catch(() => {});

  let updatedTeam;
  try {
    updatedTeam = await Team.findOneAndUpdate(
      {
        _id: invite.team,
        teamMembers: { $ne: req.user._id },
        $expr: { $lt: [{ $size: "$teamMembers" }, "$maxMembers"] },
      },
      { $addToSet: { teamMembers: req.user._id } },
      { new: true }
    ).populate("teamMembers", "username fullname email");
  } catch (err) {
    await undoAccept();
    throw err;
  }

  if (!updatedTeam) {
    await undoAccept();
    throw new ApiError(409, "Team is full or you are already a member");
  }

  await notifyUsers({
    recipientIds: [updatedTeam.leader],
    senderId: req.user._id,
    type: "general",
    title: "Team Invitation Accepted",
    message: `${req.user.fullname || req.user.username || "A student"} accepted your invitation to join "${updatedTeam.name}".`,
    relatedModel: "Team",
    relatedId: updatedTeam._id,
  }).catch(() => {});

  return res
    .status(200)
    .json(new ApiResponse(200, updatedTeam, "Invitation accepted! You have joined the team."));
});

const rejectTeamInvitation = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { invitationId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(invitationId)) {
    throw new ApiError(400, "Invalid invitation id");
  }

  const invite = await JoinRequest.findOneAndUpdate(
    {
      _id: invitationId,
      user: req.user._id,
      type: "invitation",
      status: "pending",
    },
    { $set: { status: "rejected", respondedAt: new Date() } },
    { new: true }
  );

  if (!invite) {
    throw new ApiError(404, "Pending invitation not found");
  }

  const team = await Team.findById(invite.team).select("name leader").lean();
  if (team?.leader) {
    await notifyUsers({
      recipientIds: [team.leader],
      senderId: req.user._id,
      type: "general",
      title: "Team Invitation Declined",
      message: `${req.user.fullname || req.user.username || "A student"} declined the invitation to join "${team.name}".`,
      relatedModel: "Team",
      relatedId: team._id,
    }).catch(() => {});
  }

  return res
    .status(200)
    .json(new ApiResponse(200, invite, "Team invitation declined"));
});

const acceptJoinRequest = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId, requestId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId) || !mongoose.Types.ObjectId.isValid(requestId)) {
    throw new ApiError(400, "Invalid team or request id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id name");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const request = await JoinRequest.findOneAndUpdate(
    { _id: requestId, team: teamId, status: "pending", type: { $ne: "invitation" } },
    { $set: { status: "accepted", respondedAt: new Date() } },
    { new: true }
  );
  if (!request) {
    throw new ApiError(404, "Pending request not found");
  }

  const undoAccept = () =>
    JoinRequest.findByIdAndUpdate(request._id, {
      $set: { status: "pending" },
      $unset: { respondedAt: 1 },
    }).catch(() => {
    });

  let updatedTeam;
  try {
    updatedTeam = await Team.findOneAndUpdate(
      {
        _id: teamId,
        teamMembers: { $ne: request.user },
        $expr: { $lt: [{ $size: "$teamMembers" }, "$maxMembers"] },
      },
      { $addToSet: { teamMembers: request.user } },
      { new: true }
    ).populate("teamMembers", "username fullname");
  } catch (err) {
    await undoAccept();
    throw err;
  }

  if (!updatedTeam) {
    await undoAccept();
    throw new ApiError(409, "Team is full or the user is already a member");
  }

  await notifyUsers({
    recipientIds: [request.user],
    senderId: req.user._id,
    type: "general",
    title: "Team Join Request Accepted",
    message: `Your request to join team "${team.name}" was accepted.`,
    relatedModel: "Team",
    relatedId: team._id,
    sendEmail: true,
    emailSubject: `Welcome to ${team.name}`,
  });

  return res
    .status(200)
    .json(new ApiResponse(200, updatedTeam, "Join request accepted successfully"));
});

const sendJoinRequest = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId)) {
    throw new ApiError(400, "Invalid team id");
  }

  const { message } = req.body ?? {};

  const team = await Team.findById(teamId).select("name leader teamMembers maxMembers");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  if (team.teamMembers.some((id) => id.equals(req.user._id))) {
    throw new ApiError(409, "You are already a member of this team");
  }
  if (team.teamMembers.length >= team.maxMembers) {
    throw new ApiError(409, "This team is full");
  }

  const existingInvite = await JoinRequest.findOne({
    team: team._id,
    user: req.user._id,
    type: "invitation",
    status: "pending",
  }).lean();
  if (existingInvite) {
    throw new ApiError(
      409,
      "You already have a pending invitation from this team. Check your Team Invitations to accept it."
    );
  }

  let request;
  try {
    request = await JoinRequest.create({
      team: team._id,
      user: req.user._id,
      type: "join_request",
      message: typeof message === "string" ? message.trim() : undefined,
    });
  } catch (err) {
    if (err.code === 11000) {
      throw new ApiError(409, "You already have a pending request for this team");
    }
    throw err;
  }

  await notifyUsers({
    recipientIds: [team.leader],
    senderId: req.user._id,
    type: "general",
    title: "New Team Join Request",
    message: `${req.user.fullname || "A student"} requested to join team "${team.name}".`,
    relatedModel: "Team",
    relatedId: team._id,
  });

  return res
    .status(201)
    .json(new ApiResponse(201, request, "Join request sent successfully"));
});

const rejectJoinRequest = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId, requestId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId) || !mongoose.Types.ObjectId.isValid(requestId)) {
    throw new ApiError(400, "Invalid team or request id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id name");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const request = await JoinRequest.findOneAndUpdate(
    { _id: requestId, team: teamId, status: "pending", type: { $ne: "invitation" } },
    { $set: { status: "rejected", respondedAt: new Date() } },
    { new: true }
  );

  if (!request) {
    throw new ApiError(404, "Pending request not found");
  }

  await notifyUsers({
    recipientIds: [request.user],
    senderId: req.user._id,
    type: "general",
    title: "Team Join Request Declined",
    message: `Your request to join team "${team.name}" was declined.`,
    relatedModel: "Team",
    relatedId: team._id,
    sendEmail: true,
    emailSubject: `Team Join Request Update: ${team.name}`,
  });

  return res
    .status(200)
    .json(new ApiResponse(200, request, "Join request rejected successfully"));
});

const getMyTeam = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const teams = await Team.find({
    $or: [{ teamMembers: req.user._id }, { leader: req.user._id }],
  })
    .populate("leader", "fullname username email role")
    .populate("teamMembers", "fullname username email role")
    .lean();

  const memberIds = [
    ...new Set(
      teams.flatMap((t) => (t.teamMembers || []).map((m) => m?._id).filter(Boolean).map(String))
    ),
  ];

  const profiles = memberIds.length
    ? await Profile.find({ user: { $in: memberIds } })
        .select("user profilePhoto bio roleProfile roleProfileModel student_profile")
        .lean()
    : [];

  const spIds = profiles
    .map((p) =>
      p.roleProfileModel === ROLE_PROFILE_MODEL.student
        ? p.roleProfile || p.student_profile
        : p.student_profile
    )
    .filter(Boolean);

  const studentProfiles = spIds.length
    ? await StudentProfile.find({ _id: { $in: spIds } }).select("skills interests").lean()
    : [];

  const spMap = new Map(studentProfiles.map((sp) => [String(sp._id), sp]));
  const profileMap = new Map(profiles.map((p) => [String(p.user), p]));

  const enrichedTeams = teams.map((t) => ({
    ...t,
    teamMembers: (t.teamMembers || []).map((m) => {
      const bp = profileMap.get(String(m._id));
      const spId =
        bp?.roleProfileModel === ROLE_PROFILE_MODEL.student
          ? bp?.roleProfile || bp?.student_profile
          : bp?.student_profile;
      const sp = spId ? spMap.get(String(spId)) : null;
      return {
        ...m,
        profilePhoto: bp?.profilePhoto ?? null,
        bio: bp?.bio ?? null,
        skills: Array.isArray(sp?.skills) ? sp.skills : [],
      };
    }),
  }));

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        enrichedTeams,
        enrichedTeams.length ? "Teams fetched successfully" : "You are not part of any team yet"
      )
    );
});

const removeTeamMember = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { teamId, memberId } = req.params;

  if (!mongoose.isValidObjectId(teamId) || !mongoose.isValidObjectId(memberId)) {
    throw new ApiError(400, "Invalid team or member id");
  }

  const team = await Team.findById(teamId);
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  if (!team.leader.equals(req.user._id)) {
    throw new ApiError(403, "Only the team leader can remove a team member");
  }

  if (team.leader.equals(memberId)) {
    throw new ApiError(
      400,
      "The leader cannot be removed. Transfer leadership or delete the team instead"
    );
  }

  const isMember = team.teamMembers.some((id) => id.equals(memberId));
  if (!isMember) {
    throw new ApiError(404, "This user is not a member of the team");
  }

  const updatedTeam = await Team.findOneAndUpdate(
    { _id: teamId, leader: req.user._id },
    { $pull: { teamMembers: memberId } },
    { new: true }
  ).populate("teamMembers", "fullname username email role");

  if (!updatedTeam) {
    throw new ApiError(409, "Could not remove the member, please try again");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, updatedTeam, "Team member removed successfully"));
});

export {
  createTeam,
  addMembers,
  getTeamRequests,
  getTeamInvitations,
  cancelTeamInvitation,
  getMyInvitationsAndRequests,
  acceptTeamInvitation,
  rejectTeamInvitation,
  acceptJoinRequest,
  sendJoinRequest,
  rejectJoinRequest,
  getMyTeam,
  removeTeamMember,
};