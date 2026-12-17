import mongoose from "mongoose";
import { asyncHandler } from "../utils/async-handler.js";
import { Profile } from '../models/profile.models.js';
import { FacultyProfile } from "../models/faculty-profile.models.js";
import { MentorshipRequest } from "../models/mentorship-request.models.js";
import { Project } from "../models/project.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { Proposal, PROPOSAL_SECTIONS } from "../models/proposal.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";
import { ProgressUpdate } from "../models/progress-update.models.js";
import { updateProjectLifecycle } from "../utils/project-lifecycle.js";
import {
  getActiveMentorshipTeamIdsForFaculty,
  getFacultyMaxTeams,
} from "../utils/mentorship.service.js";
import { notifyUsers, getTeamRecipientIds } from "../utils/notification.service.js";

const getFacultyProfileOrThrow = async (userId, forbiddenMessage) => {
  const profile = await Profile.findOne({ user: userId }).select("roleProfile roleProfileModel");
  if (!profile?.roleProfile || profile.roleProfileModel !== ROLE_PROFILE_MODEL.faculty) {
    throw new ApiError(403, forbiddenMessage);
  }
  return profile.roleProfile;
};


const getMentorshipRequests = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const profile = await Profile.findOne({ user: req.user._id }).select("roleProfile roleProfileModel");
  if (!profile?.roleProfile || profile.roleProfileModel !== ROLE_PROFILE_MODEL.faculty) {
    return res
      .status(200)
      .json(new ApiResponse(200, { requests: [], maxTeams: 5 }, "Complete your faculty profile to receive mentorship requests"));
  }
  const facultyProfileId = profile.roleProfile;

  const [faculty, reqDocs] = await Promise.all([
    FacultyProfile.findById(facultyProfileId)
      .select("isRequested requestedBy isRequestAccepted maxTeams updatedAt")
      .populate({
        path: "requestedBy",
        select: "name description maxMembers leader teamMembers",
        populate: [
          { path: "leader", select: "username fullname" },
          { path: "teamMembers", select: "username fullname" },
        ],
      })
      .lean(),
    MentorshipRequest.find({
      faculty: facultyProfileId,
      status: { $in: ["pending", "accepted"] },
    })
      .populate({
        path: "team",
        select: "name description maxMembers leader teamMembers",
        populate: [
          { path: "leader", select: "username fullname" },
          { path: "teamMembers", select: "username fullname" },
        ],
      })
      .sort({ createdAt: -1 })
      .lean(),
  ]);

  if (!faculty) {
    throw new ApiError(404, "Faculty profile not found");
  }

  const teamIds = new Set();
  const requests = [];

  for (const r of reqDocs) {
    if (!r.team) continue;
    teamIds.add(String(r.team._id));
    requests.push({
      _id: r._id,
      status: r.status,
      message: r.message || null,
      team: r.team,
      updatedAt: r.respondedAt || r.updatedAt || r.createdAt,
    });
  }

  if (faculty.isRequested && faculty.requestedBy && !teamIds.has(String(faculty.requestedBy._id))) {
    teamIds.add(String(faculty.requestedBy._id));
    requests.push({
      _id: null,
      isLegacy: true,
      status: faculty.isRequestAccepted ? "accepted" : "pending",
      team: faculty.requestedBy,
      updatedAt: faculty.updatedAt,
    });
  }

  if (requests.length === 0) {
    return res
      .status(200)
      .json(new ApiResponse(200, { requests: [], maxTeams: getFacultyMaxTeams(faculty) }, "No mentorship requests"));
  }

  const allProjects = await Project.find({ team: { $in: [...teamIds] } })
    .select("projectName projectDescription status technologies estimatedDuration problem team")
    .populate("problem", "title category severity urgency")
    .lean();

  const projectsByTeam = new Map();
  for (const p of allProjects) {
    const tid = String(p.team);
    if (!projectsByTeam.has(tid)) projectsByTeam.set(tid, []);
    projectsByTeam.get(tid).push(p);
  }

  const enriched = requests.map((r) => ({
    ...r,
    projects: projectsByTeam.get(String(r.team._id)) || [],
  }));

  return res
    .status(200)
    .json(
      new ApiResponse(
        200,
        { requests: enriched, maxTeams: getFacultyMaxTeams(faculty) },
        "Mentorship requests fetched successfully"
      )
    );
});

const acceptMentorshipRequest = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can accept mentorship requests"
  );

  const faculty = await FacultyProfile.findById(facultyProfileId)
    .select("maxTeams isRequested requestedBy isRequestAccepted")
    .populate("requestedBy", "name");
  if (!faculty) {
    throw new ApiError(404, "Faculty profile not found");
  }

  const maxTeams = getFacultyMaxTeams(faculty);
  const activeTeamIds = await getActiveMentorshipTeamIdsForFaculty(facultyProfileId);
  if (activeTeamIds.length >= maxTeams) {
    throw new ApiError(
      409,
      `You have reached your mentorship capacity (${activeTeamIds.length}/${maxTeams} teams)`
    );
  }

  const { requestId, teamId } = req.body ?? {};
  const query = { faculty: facultyProfileId, status: "pending" };
  if (requestId && mongoose.isValidObjectId(requestId)) query._id = requestId;
  if (teamId && mongoose.isValidObjectId(teamId)) query.team = teamId;

  const acceptedDoc = await MentorshipRequest.findOneAndUpdate(
    query,
    { $set: { status: "accepted", respondedAt: new Date() } },
    { new: true }
  ).populate("team", "name");

  if (acceptedDoc) {
    const teamRecipients = await getTeamRecipientIds(acceptedDoc.team?._id);
    if (teamRecipients.length > 0) {
      await notifyUsers({
        recipientIds: teamRecipients,
        senderId: req.user._id,
        type: "mentorship_accepted",
        title: "Mentorship Request Accepted",
        message: `${req.user.fullname || "Faculty"} accepted your mentorship request for team "${acceptedDoc.team?.name}".`,
        relatedModel: "Team",
        relatedId: acceptedDoc.team?._id,
        sendEmail: true,
        emailSubject: `Mentorship Request Accepted for ${acceptedDoc.team?.name}`,
      });
    }

    return res
      .status(200)
      .json(new ApiResponse(200, acceptedDoc, "Mentorship request accepted successfully"));
  }

  // Legacy fallback
  const legacyMatch =
    faculty.isRequested &&
    !faculty.isRequestAccepted &&
    faculty.requestedBy &&
    (!teamId || String(faculty.requestedBy._id) === String(teamId));

  if (!legacyMatch) {
    throw new ApiError(404, "No pending mentorship request found");
  }

  faculty.isRequestAccepted = true;
  await faculty.save();

  const teamRecipients = await getTeamRecipientIds(faculty.requestedBy?._id);
  if (teamRecipients.length > 0) {
    await notifyUsers({
      recipientIds: teamRecipients,
      senderId: req.user._id,
      type: "mentorship_accepted",
      title: "Mentorship Request Accepted",
      message: `${req.user.fullname || "Faculty"} accepted your mentorship request for team "${faculty.requestedBy?.name}".`,
      relatedModel: "Team",
      relatedId: faculty.requestedBy?._id,
      sendEmail: true,
      emailSubject: `Mentorship Request Accepted for ${faculty.requestedBy?.name}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, faculty, "Mentorship request accepted successfully"));
});

const rejectMentorshipRequest = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can reject mentorship requests"
  );

  const { requestId, teamId } = req.body ?? {};
  const query = { faculty: facultyProfileId, status: "pending" };
  if (requestId && mongoose.isValidObjectId(requestId)) query._id = requestId;
  if (teamId && mongoose.isValidObjectId(teamId)) query.team = teamId;

  const rejectedDoc = await MentorshipRequest.findOneAndUpdate(
    query,
    { $set: { status: "rejected", respondedAt: new Date() } },
    { new: true }
  );

  if (rejectedDoc) {
    const teamRecipients = await getTeamRecipientIds(rejectedDoc.team);
    if (teamRecipients.length > 0) {
      await notifyUsers({
        recipientIds: teamRecipients,
        senderId: req.user._id,
        type: "mentorship_rejected",
        title: "Mentorship Request Declined",
        message: `${req.user.fullname || "Faculty"} declined your mentorship request.`,
        relatedModel: "Team",
        relatedId: rejectedDoc.team,
        sendEmail: true,
        emailSubject: "Mentorship Request Declined",
      });
    }

    return res
      .status(200)
      .json(new ApiResponse(200, rejectedDoc, "Mentorship request rejected successfully"));
  }

  // Legacy fallback
  const existingPending = await FacultyProfile.findOne({
    _id: facultyProfileId,
    isRequested: true,
    isRequestAccepted: { $ne: true },
    ...(teamId && mongoose.isValidObjectId(teamId) ? { requestedBy: teamId } : {}),
  }).select("requestedBy");

  if (!existingPending) {
    throw new ApiError(404, "No pending mentorship request found");
  }

  const faculty = await FacultyProfile.findOneAndUpdate(
    {
      _id: facultyProfileId,
      isRequested: true,
      isRequestAccepted: { $ne: true },
    },
    {
      $set: { isRequested: false, isRequestAccepted: false },
      $unset: { requestedBy: "" },
    },
    { new: true }
  ).select("isRequested isRequestAccepted");

  if (!faculty) {
    throw new ApiError(404, "No pending mentorship request found");
  }

  const teamRecipients = await getTeamRecipientIds(existingPending.requestedBy);
  if (teamRecipients.length > 0) {
    await notifyUsers({
      recipientIds: teamRecipients,
      senderId: req.user._id,
      type: "mentorship_rejected",
      title: "Mentorship Request Declined",
      message: `${req.user.fullname || "Faculty"} declined your mentorship request.`,
      relatedModel: "Team",
      relatedId: existingPending.requestedBy,
      sendEmail: true,
      emailSubject: "Mentorship Request Declined",
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, faculty, "Mentorship request rejected successfully"));
});

const rejectProposal = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { proposalId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(proposalId)) {
    throw new ApiError(400, "Invalid proposal id");
  }

  const { rejectionReason } = req.body ?? {};
  if (typeof rejectionReason !== "string" || !rejectionReason.trim()) {
    throw new ApiError(400, "Rejection reason cannot be empty");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can reject proposals"
  );

  const teamIds = await getActiveMentorshipTeamIdsForFaculty(facultyProfileId);
  if (teamIds.length === 0) {
    throw new ApiError(403, "You are not mentoring any team");
  }

  const proposal = await Proposal.findOneAndUpdate(
    {
      _id: proposalId,
      team: { $in: teamIds },
      isRejected: { $ne: true },
      status: { $in: ["submitted", "under_review"] },
    },
    {
      $set: {
        isRejected: true,
        status: "rejected",
        rejectedAt: new Date(),
        rejectedBy: req.user._id,
        rejectionReason: rejectionReason.trim(),
      },
      $push: {
        statusHistory: {
          status: "rejected",
          by: req.user._id,
          note: rejectionReason.trim(),
        },
      },
    },
    { new: true }
  );

  if (!proposal) {
    throw new ApiError(404, "Proposal not found or it can no longer be rejected");
  }

  await updateProjectLifecycle(
    proposal.project,
    "on_hold",
    req.user._id,
    "Project proposal rejected by faculty mentor"
  );

  const teamRecipients = await getTeamRecipientIds(proposal.team);
  if (teamRecipients.length > 0) {
    await notifyUsers({
      recipientIds: teamRecipients,
      senderId: req.user._id,
      type: "proposal_rejected",
      title: "Proposal Rejected",
      message: `Proposal "${proposal.title}" was rejected. Reason: ${rejectionReason.trim()}`,
      relatedModel: "Proposal",
      relatedId: proposal._id,
      sendEmail: true,
      emailSubject: `Proposal Rejected: ${proposal.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, proposal, "Proposal rejected successfully"));
});

const suggestChanges = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { proposalId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(proposalId)) {
    throw new ApiError(400, "Invalid proposal id");
  }

  const { suggestions } = req.body ?? {};
  if (!Array.isArray(suggestions) || suggestions.length === 0 || suggestions.length > 10) {
    throw new ApiError(400, "suggestions must be an array of 1 to 10 items");
  }

  const cleaned = suggestions.map((s, i) => {
    if (typeof s !== "object" || s === null || Array.isArray(s)) {
      throw new ApiError(400, `suggestions[${i}] must be an object`);
    }
    const message = typeof s.message === "string" ? s.message.trim() : "";
    if (!message) {
      throw new ApiError(400, `suggestions[${i}].message is required`);
    }
    const section = s.section === undefined ? "general" : s.section;
    if (!PROPOSAL_SECTIONS.includes(section)) {
      throw new ApiError(400, `suggestions[${i}].section must be one of: ${PROPOSAL_SECTIONS.join(", ")}`);
    }
    return { suggestedBy: req.user._id, section, message };
  });

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can suggest changes"
  );

  const teamIds = await getActiveMentorshipTeamIdsForFaculty(facultyProfileId);
  if (teamIds.length === 0) {
    throw new ApiError(403, "You are not mentoring any team");
  }

  const proposal = await Proposal.findOneAndUpdate(
    {
      _id: proposalId,
      team: { $in: teamIds },
      isRejected: { $ne: true },
      status: { $in: ["submitted", "under_review", "needs_revision"] },
    },
    {
      $push: {
        suggestions: { $each: cleaned },
        statusHistory: {
          status: "needs_revision",
          by: req.user._id,
          note: `${cleaned.length} suggestion(s) added`,
        },
      },
      $set: { status: "needs_revision" },
    },
    { new: true, runValidators: true }
  ).select("title status team suggestions");

  if (!proposal) {
    throw new ApiError(404, "Proposal not found or it can no longer receive suggestions");
  }

  const teamRecipients = await getTeamRecipientIds(proposal.team);
  if (teamRecipients.length > 0) {
    await notifyUsers({
      recipientIds: teamRecipients,
      senderId: req.user._id,
      type: "proposal_changes_requested",
      title: "Proposal Revisions Requested",
      message: `Faculty added ${cleaned.length} suggestion(s) on proposal "${proposal.title}".`,
      relatedModel: "Proposal",
      relatedId: proposal._id,
      sendEmail: true,
      emailSubject: `Proposal Revisions Requested: ${proposal.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, proposal, "Suggestions sent to the team successfully"));
});

const acceptProposal = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { proposalId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(proposalId)) {
    throw new ApiError(400, "Invalid proposal id");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can accept proposals"
  );

  const teamIds = await getActiveMentorshipTeamIdsForFaculty(facultyProfileId);
  if (teamIds.length === 0) {
    throw new ApiError(403, "You are not mentoring any team");
  }

  const proposal = await Proposal.findOneAndUpdate(
    {
      _id: proposalId,
      team: { $in: teamIds },
      isRejected: { $ne: true },
      status: { $in: ["submitted", "under_review"] },
    },
    {
      $set: {
        status: "approved",
        approvedAt: new Date(),
        approvedBy: req.user._id,
      },
      $push: {
        statusHistory: {
          status: "approved",
          by: req.user._id,
          note: "Proposal approved by faculty mentor",
        },
      },
    },
    { new: true, runValidators: true }
  );

  if (!proposal) {
    throw new ApiError(404, "Proposal not found or it can no longer be accepted");
  }

  await updateProjectLifecycle(
    proposal.project,
    "proposal_approved",
    req.user._id,
    "Project proposal approved by faculty mentor"
  );

  const teamRecipients = await getTeamRecipientIds(proposal.team);
  if (teamRecipients.length > 0) {
    await notifyUsers({
      recipientIds: teamRecipients,
      senderId: req.user._id,
      type: "proposal_approved",
      title: "Proposal Approved",
      message: `Congratulations! Proposal "${proposal.title}" has been approved.`,
      relatedModel: "Proposal",
      relatedId: proposal._id,
      sendEmail: true,
      emailSubject: `Proposal Approved: ${proposal.title}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, proposal, "Proposal accepted successfully"));
});

const seeProjectProgress = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { projectId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can view project progress"
  );

  const teamIds = await getActiveMentorshipTeamIdsForFaculty(facultyProfileId);
  if (teamIds.length === 0) {
    throw new ApiError(403, "You are not mentoring any team");
  }

  const project = await Project.findOne({ _id: projectId, team: { $in: teamIds } })
    .select("projectName technologies estimatedDuration problem team")
    .populate("problem", "title category")
    .populate("team", "name")
    .lean();

  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);

  const [updates, total, latest] = await Promise.all([
    ProgressUpdate.find({ project: project._id })
      .select("-project -team")
      .populate("postedBy", "username fullname")
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    ProgressUpdate.countDocuments({ project: project._id }),
    ProgressUpdate.findOne({ project: project._id, percentComplete: { $exists: true } })
      .sort({ createdAt: -1 })
      .select("percentComplete")
      .lean(),
  ]);

  const totalPages = Math.ceil(total / limit);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        project,
        latestPercentComplete: latest?.percentComplete ?? null,
        updates,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      "Project progress fetched successfully"
    )
  );
});
const getMentoredProposals = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const profile = await Profile.findOne({ user: req.user._id }).select("roleProfile roleProfileModel");
  if (!profile?.roleProfile || profile.roleProfileModel !== ROLE_PROFILE_MODEL.faculty) {
    return res
      .status(200)
      .json(new ApiResponse(200, [], "Complete your faculty profile to view mentored proposals"));
  }

  const teamIds = await getActiveMentorshipTeamIdsForFaculty(profile.roleProfile);
  if (teamIds.length === 0) {
    return res
      .status(200)
      .json(new ApiResponse(200, [], "You are not mentoring any team yet"));
  }

  const filter = { team: { $in: teamIds }, status: { $ne: "draft" } };
  if (req.query.status) {
    const status = String(req.query.status);
    const validStatuses = ["draft", "submitted", "under_review", "needs_revision", "approved", "rejected"];
    if (!validStatuses.includes(status)) {
      throw new ApiError(400, "Invalid proposal status filter");
    }
    filter.status = status;
  }

  const proposals = await Proposal.find(filter)
    .populate("project", "projectName status")
    .populate("team", "name")
    .populate("createdBy", "fullname username")
    .sort({ updatedAt: -1 });

  return res
    .status(200)
    .json(new ApiResponse(200, proposals, "Mentored proposals fetched successfully"));
});

const getMentoredProposalDetails = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { proposalId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(proposalId)) {
    throw new ApiError(400, "Invalid proposal id");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can view mentored proposals"
  );

  const teamIds = await getActiveMentorshipTeamIdsForFaculty(facultyProfileId);
  if (teamIds.length === 0) {
    throw new ApiError(403, "You are not mentoring any team");
  }

  const proposal = await Proposal.findOne({ _id: proposalId, team: { $in: teamIds } })
    .populate("project", "projectName projectDescription status")
    .populate("team", "name leader teamMembers")
    .populate("createdBy", "fullname username")
    .populate("suggestions.suggestedBy", "fullname username");

  if (!proposal) {
    throw new ApiError(404, "Proposal not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, proposal, "Proposal details fetched successfully"));
});

const getMentoredTeam = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const profile = await Profile.findOne({ user: req.user._id }).select("roleProfile roleProfileModel");
  if (!profile?.roleProfile || profile.roleProfileModel !== ROLE_PROFILE_MODEL.faculty) {
    return res.status(200).json(
      new ApiResponse(
        200,
        {
          team: null,
          teams: [],
          projects: [],
          maxTeams: 5,
          activeTeamCount: 0,
          remainingCapacity: 5,
        },
        "Complete your faculty profile to view mentored teams"
      )
    );
  }
  const facultyProfileId = profile.roleProfile;

  const [faculty, acceptedDocs] = await Promise.all([
    FacultyProfile.findById(facultyProfileId)
      .select("maxTeams isRequested isRequestAccepted requestedBy updatedAt")
      .populate({
        path: "requestedBy",
        select: "name description maxMembers leader teamMembers",
        populate: [
          { path: "leader", select: "fullname username email" },
          { path: "teamMembers", select: "fullname username email" },
        ],
      })
      .lean(),
    MentorshipRequest.find({ faculty: facultyProfileId, status: "accepted" })
      .populate({
        path: "team",
        select: "name description maxMembers leader teamMembers",
        populate: [
          { path: "leader", select: "fullname username email" },
          { path: "teamMembers", select: "fullname username email" },
        ],
      })
      .sort({ respondedAt: -1, updatedAt: -1 })
      .lean(),
  ]);

  const maxTeams = getFacultyMaxTeams(faculty);
  const teamMap = new Map();
  const mentoredSinceByTeam = {};

  for (const doc of acceptedDocs) {
    if (!doc.team) continue;
    const tid = String(doc.team._id);
    teamMap.set(tid, doc.team);
    mentoredSinceByTeam[tid] = doc.respondedAt || doc.updatedAt || doc.createdAt;
  }

  if (
    faculty?.isRequested &&
    faculty?.isRequestAccepted &&
    faculty?.requestedBy &&
    !teamMap.has(String(faculty.requestedBy._id))
  ) {
    const tid = String(faculty.requestedBy._id);
    teamMap.set(tid, faculty.requestedBy);
    mentoredSinceByTeam[tid] = faculty.updatedAt;
  }

  const teams = [...teamMap.values()];
  if (teams.length === 0) {
    return res.status(200).json(
      new ApiResponse(
        200,
        {
          team: null,
          teams: [],
          projects: [],
          maxTeams,
          activeTeamCount: 0,
          remainingCapacity: maxTeams,
        },
        "You are not mentoring any team yet"
      )
    );
  }

  const projects = await Project.find({ team: { $in: teams.map((t) => t._id) } })
    .select("projectName projectDescription status technologies estimatedDuration problem team updatedAt")
    .populate("problem", "title category severity urgency")
    .lean();

  const firstTeamId = String(teams[0]._id);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        team: teams[0],
        teams,
        projects,
        maxTeams,
        activeTeamCount: teams.length,
        remainingCapacity: Math.max(0, maxTeams - teams.length),
        mentoredSince: mentoredSinceByTeam[firstTeamId] || faculty?.updatedAt,
        mentoredSinceByTeam,
      },
      "Mentored teams fetched successfully"
    )
  );
});

const endMentorship = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can end mentorship"
  );

  const targetTeamId = req.body?.teamId || req.query?.teamId;
  const targetRequestId = req.body?.requestId || req.query?.requestId;

  const query = { faculty: facultyProfileId, status: "accepted" };
  if (targetRequestId && mongoose.isValidObjectId(targetRequestId)) query._id = targetRequestId;
  if (targetTeamId && mongoose.isValidObjectId(targetTeamId)) query.team = targetTeamId;

  const endedDoc = await MentorshipRequest.findOneAndUpdate(
    query,
    { $set: { status: "ended", endedAt: new Date() } },
    { new: true }
  ).populate("team", "name");

  if (endedDoc?.team) {
    const teamRecipients = await getTeamRecipientIds(endedDoc.team._id);
    if (teamRecipients.length > 0) {
      await notifyUsers({
        recipientIds: teamRecipients,
        senderId: req.user._id,
        type: "mentorship_cancelled",
        title: "Mentorship Ended",
        message: `${req.user.fullname || "Faculty"} has ended mentorship for team "${endedDoc.team.name}".`,
        relatedModel: "Team",
        relatedId: endedDoc.team._id,
        sendEmail: true,
        emailSubject: `Mentorship Ended for ${endedDoc.team.name}`,
      });
    }

    return res
      .status(200)
      .json(new ApiResponse(200, { teamId: endedDoc.team._id }, "Mentorship ended successfully"));
  }

  // Legacy fallback
  const existing = await FacultyProfile.findOne({
    _id: facultyProfileId,
    isRequested: true,
    isRequestAccepted: true,
    ...(targetTeamId && mongoose.isValidObjectId(targetTeamId) ? { requestedBy: targetTeamId } : {}),
  })
    .select("requestedBy")
    .populate("requestedBy", "name");

  if (!existing?.requestedBy) {
    throw new ApiError(404, "No active mentorship found");
  }

  await FacultyProfile.updateOne(
    { _id: facultyProfileId, isRequested: true, isRequestAccepted: true },
    {
      $set: { isRequested: false, isRequestAccepted: false },
      $unset: { requestedBy: "" },
    }
  );

  const teamRecipients = await getTeamRecipientIds(existing.requestedBy._id);
  if (teamRecipients.length > 0) {
    await notifyUsers({
      recipientIds: teamRecipients,
      senderId: req.user._id,
      type: "mentorship_cancelled",
      title: "Mentorship Ended",
      message: `${req.user.fullname || "Faculty"} has ended mentorship for team "${existing.requestedBy.name}".`,
      relatedModel: "Team",
      relatedId: existing.requestedBy._id,
      sendEmail: true,
      emailSubject: `Mentorship Ended for ${existing.requestedBy.name}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { teamId: existing.requestedBy._id }, "Mentorship ended successfully"));
});

const startProposalReview = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { proposalId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(proposalId)) {
    throw new ApiError(400, "Invalid proposal id");
  }

  const facultyProfileId = await getFacultyProfileOrThrow(
    req.user._id,
    "Only faculty can review proposals"
  );

  const teamIds = await getActiveMentorshipTeamIdsForFaculty(facultyProfileId);
  if (teamIds.length === 0) {
    throw new ApiError(403, "You are not mentoring any team");
  }

  const proposal = await Proposal.findOneAndUpdate(
    {
      _id: proposalId,
      team: { $in: teamIds },
      isRejected: { $ne: true },
      status: "submitted",
    },
    {
      $set: { status: "under_review" },
      $push: { statusHistory: { status: "under_review", by: req.user._id } },
    },
    { new: true }
  ).select("title status");

  if (!proposal) {
    throw new ApiError(404, "Submitted proposal not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, proposal, "Proposal review started"));
});

export {
  getMentorshipRequests,
  acceptMentorshipRequest,
  rejectMentorshipRequest,
  getMentoredTeam,
  endMentorship,
  getMentoredProposals,
  getMentoredProposalDetails,
  startProposalReview,
  acceptProposal,
  rejectProposal,
  suggestChanges,
  seeProjectProgress,
};