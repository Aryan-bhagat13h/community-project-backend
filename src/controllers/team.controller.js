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

  const { userIds, identifiers } = req.body ?? {};
  const rawInputs = Array.isArray(userIds)
    ? userIds
    : Array.isArray(identifiers)
      ? identifiers
      : typeof req.body?.identifier === "string"
        ? [req.body.identifier]
        : [];

  const cleanedInputs = rawInputs.map((v) => String(v || "").trim()).filter(Boolean);
  if (cleanedInputs.length === 0) {
    throw new ApiError(400, "Provide a valid User ID, username, or email to add");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id });
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const resolvedIds = [];
  for (const raw of cleanedInputs) {
    if (mongoose.Types.ObjectId.isValid(raw)) {
      resolvedIds.push(raw);
      continue;
    }
    const normalized = raw.replace(/^@/, "").toLowerCase();
    const matchedUser = await User.findOne({
      $or: [{ username: normalized }, { email: normalized }],
    })
      .select("_id")
      .lean();
    if (!matchedUser) {
      throw new ApiError(404, `No user found matching "${raw}"`);
    }
    resolvedIds.push(String(matchedUser._id));
  }

  const existing = new Set(team.teamMembers.map(String));
  const newIds = [...new Set(resolvedIds.map(String))].filter((id) => !existing.has(id));

  if (newIds.length === 0) {
    throw new ApiError(409, "All of these users are already members");
  }

  const slotsLeft = team.maxMembers - team.teamMembers.length;
  if (newIds.length > slotsLeft) {
    throw new ApiError(409, `Only ${slotsLeft} slot(s) left in this team`);
  }

  const foundUsers = await User.countDocuments({ _id: { $in: newIds } });
  if (foundUsers !== newIds.length) {
    throw new ApiError(404, "One or more users were not found");
  }

  const updatedTeam = await Team.findOneAndUpdate(
    {
      _id: teamId,
      leader: req.user._id,
      $expr: {
        $lte: [{ $add: [{ $size: "$teamMembers" }, newIds.length] }, "$maxMembers"],
      },
    },
    { $addToSet: { teamMembers: { $each: newIds } } },
    { new: true }
  ).populate("teamMembers", "username fullname email");

  if (!updatedTeam) {
    throw new ApiError(409, "Team no longer has enough free slots");
  }

  await JoinRequest.updateMany(
    { team: teamId, user: { $in: newIds }, status: "pending" },
    { $set: { status: "accepted", respondedAt: new Date() } }
  );

  return res
    .status(200)
    .json(new ApiResponse(200, updatedTeam, "Members added successfully"));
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

  const requests = await JoinRequest.find({ team: teamId, status: "pending" })
    .populate("user", "username fullname")
    .sort({ createdAt: -1 })
    .lean();

  return res
    .status(200)
    .json(new ApiResponse(200, requests, "Join requests fetched successfully"));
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
    { _id: requestId, team: teamId, status: "pending" },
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

  let request;
  try {
    request = await JoinRequest.create({
      team: team._id,
      user: req.user._id,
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
    { _id: requestId, team: teamId, status: "pending" },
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

export {createTeam, addMembers, getTeamRequests, acceptJoinRequest,sendJoinRequest, rejectJoinRequest, getMyTeam, removeTeamMember}