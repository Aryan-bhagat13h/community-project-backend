import mongoose from "mongoose";
import {ApiError} from '../utils/api-error.js';
import { asyncHandler } from '../utils/async-handler.js';
import { ApiResponse } from '../utils/api-response.js';
import { Problem } from '../models/problem.models.js';
import { SavedProblem } from '../models/saved-problem.models.js';
import { Project } from "../models/project.models.js";
import {Team} from '../models/team-models.js';
import { FacultyProfile } from "../models/faculty-profile.models.js";
import { MentorshipRequest } from "../models/mentorship-request.models.js";
import { StudentProfile } from "../models/student-profile.models.js";
import { Profile } from "../models/profile.models.js";
import { User } from "../models/user.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";
import { ProgressUpdate } from "../models/progress-update.models.js";
import {
  getActiveMentorshipTeamIdsForFaculty,
  getActiveTeamCountMapForFaculties,
  getFacultyMaxTeams,
  getTeamMentorshipRecord,
} from "../utils/mentorship.service.js";
import {
  notifyUsers,
  getFacultyUserId,
  getTeamMentorUserId,
} from "../utils/notification.service.js";
import {
  getRecommendationsForStudent,
  invalidateRecommendationCache,
  recordProblemInteraction,
  recordRecommendationFeedback,
} from "../utils/recommendation.service.js";
import { RECOMMENDATION_FEEDBACK_TYPES } from "../models/recommendation-feedback.models.js";

const browseProblems = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const allowedValues = {
    severity: ["low", "moderate", "high", "critical"],
    urgency: ["low", "moderate", "urgent", "emergency"],
    locationType: [
      "urban", "rural", "semi_urban", "campus", "other",
    ],
  };

  const asString = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const toList = (v) => {
    const s = asString(v);
    return s ? s.split(",").map((i) => i.trim()).filter(Boolean) : [];
  };

  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 50);

  const filter = {
    verificationStatus: "verified",
    isDeleted: false,
    isRejected: { $ne: true },
  };

  if (String(req.query.adopted) === "true") {
    const userTeams = await Team.find({
      $or: [{ leader: req.user._id }, { teamMembers: req.user._id }],
    })
      .select("leader teamMembers")
      .lean();
    const eligibleAdopters = new Set([String(req.user._id)]);
    for (const t of userTeams) {
      if (t.leader) eligibleAdopters.add(String(t.leader));
      for (const m of t.teamMembers || []) eligibleAdopters.add(String(m));
    }
    const adopterIds = [...eligibleAdopters];
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [
        { isAdopted: true, adoptedBy: { $in: adopterIds } },
        { "adoptions.user": { $in: adopterIds } },
      ],
    });
  } else if (String(req.query.excludeAdoptedByMe) === "true") {
    filter.adoptedBy = { $ne: req.user._id };
    filter["adoptions.user"] = { $ne: req.user._id };
  }

  for (const [field, allowed] of Object.entries(allowedValues)) {
    const list = toList(req.query[field]);
    if (list.length === 0) continue;

    const invalid = list.filter((v) => !allowed.includes(v));
    if (invalid.length > 0) {
      throw new ApiError(400, `Invalid ${field}: ${invalid.join(", ")}`);
    }
    filter[field] = { $in: list };
  }

  const skills = toList(req.query.skills);
  if (skills.length > 0) {
    filter.skills = {
      $in: skills.map((s) => new RegExp(`^${escapeRegex(s)}$`, "i")),
    };
  }

  const search = asString(req.query.search);
  if (search) {
    const pattern = new RegExp(escapeRegex(search), "i");
    filter.$or = [{ title: pattern }, { description: pattern }];
  }

  const sortableFields = ["createdAt", "approxNoPeopleAffected"];
  const sortBy = sortableFields.includes(req.query.sortBy) ? req.query.sortBy : "createdAt";
  const sortOrder = req.query.order === "asc" ? 1 : -1;

  const [problems, total] = await Promise.all([
    Problem.find(filter)
      .select(
        "title description category subCategory location locationType severity urgency skills approxNoPeopleAffected affectedGroups problemPhoto isAdopted adoptedBy adoptions resolutionStatus reportedBy createdAt"
      )
      .populate("reportedBy", "username fullname")
      .sort({ [sortBy]: sortOrder, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Problem.countDocuments(filter),
  ]);

  const problemIds = problems.map((p) => p._id);
  const attemptCounts = problemIds.length
    ? await Project.aggregate([
        { $match: { problem: { $in: problemIds }, status: { $ne: "cancelled" } } },
        { $group: { _id: "$problem", count: { $sum: 1 } } },
      ])
    : [];
  const attemptCountMap = new Map(
    attemptCounts.map((row) => [String(row._id), row.count])
  );

  const enrichedProblems = problems.map((p) => {
    const adoptionUsers = (p.adoptions || []).map((a) => String(a.user));
    const isAdoptedByMe =
      adoptionUsers.includes(String(req.user._id)) ||
      (Boolean(p.isAdopted) && String(p.adoptedBy || "") === String(req.user._id));
    return {
      ...p,
      isAdoptedByMe,
      adoptionCount: Math.max(adoptionUsers.length, p.isAdopted ? 1 : 0),
      solutionAttemptsCount: attemptCountMap.get(String(p._id)) || 0,
    };
  });

  const totalPages = Math.ceil(total / limit);

  return res
    .status(200)
    .set("Cache-Control", "private, max-age=15")
    .json(
      new ApiResponse(
        200,
        {
          problems: enrichedProblems,
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      },
      "Problems fetched successfully"
    )
  );
});

const savedProblem = asyncHandler(async(req,res) => {
  if(!req.user?._id){
    throw new ApiError(401, "Unauthorised access");
  }

  const {problemId} = req.params;

  if(!mongoose.Types.ObjectId.isValid(problemId)){
    throw new ApiError(400, "Invalid problem id");
  }

  const problem = await Problem.findOne({
    _id: problemId,
    isDeleted: false,
    verificationStatus: "verified"
  });

  if(!problem){
    throw new ApiError(404, "Problem not found");
  }

  let savedDoc;
  try {
    savedDoc = await SavedProblem.create({ user: req.user._id, problem: problem._id });
  } catch (err) {
    if (err.code === 11000) {
      throw new ApiError(409, "Problem already saved");
    }
    throw err;
  }

  return res
    .status(200)
    .json(new ApiResponse(200, savedDoc, "Problem saved successfully"));
});

const unsaveProblem = asyncHandler(async(req, res) => {
  if(!req.user?._id){
    throw new ApiError(401, "Unauthorised access");
  }

  const {problemId} = req.params;
  if(!mongoose.Types.ObjectId.isValid(problemId)){
    throw new ApiError(400, "Invalid problem Id");
  }

  const result = await SavedProblem.deleteOne({user: req.user._id, problem: problemId});
  if(result.deletedCount === 0){
    throw new ApiError(404, "Saved problem not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, {problemId}, "Unsaved problem successfully"));
});

const getSavedProblems = asyncHandler(async(req,res) => {
  if(!req.user?._id){
    throw new ApiError(401, "Unauthorised access");
  }

  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 50);

  const [saved, total] = await Promise.all([
    SavedProblem.find({ user: req.user._id })
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate({
        path: "problem",
        match: { isDeleted: false },
        select: "title description location locationType severity urgency skills problemPhoto isAdopted adoptedBy reportedBy verificationStatus",
        populate: { path: "reportedBy", select: "username fullname" },
      })
      .lean(),
    SavedProblem.countDocuments({ user: req.user._id }),
  ]);

  const problems = saved
    .filter((s) => s.problem)
    .map((s) => ({ ...s.problem, savedAt: s.createdAt }));

  return res
  .status(200)
  .json(new ApiResponse(
      200,
      { problems, pagination: { total, page, limit, totalPages: Math.ceil(total / limit) } },
      "Saved problems fetched successfully"
    ));
});

const adoptProblem = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const existing = await Problem.findOne({
    _id: problemId,
    isDeleted: false,
    isRejected: { $ne: true },
    verificationStatus: "verified",
  }).select("title isAdopted adoptedBy adoptedAt adoptions");

  if (!existing) {
    throw new ApiError(404, "Problem not found or no longer available for adoption");
  }

  const alreadyAdoptedByUser =
    (existing.adoptions || []).some((a) => String(a.user) === String(req.user._id)) ||
    (existing.isAdopted && String(existing.adoptedBy || "") === String(req.user._id));

  if (alreadyAdoptedByUser) {
    throw new ApiError(409, "You have already adopted this problem");
  }

  const now = new Date();
  const update = {
    $push: { adoptions: { user: req.user._id, adoptedAt: now } },
    $set: {
      isAdopted: true,
      ...(!existing.adoptedBy ? { adoptedBy: req.user._id, adoptedAt: now } : {}),
    },
  };

  const problem = await Problem.findByIdAndUpdate(problemId, update, {
    new: true,
  }).select("title isAdopted adoptedBy adoptedAt adoptions");

  await recordProblemInteraction(req.user._id, problemId, "adopt");
  invalidateRecommendationCache(req.user._id);

  return res
    .status(200)
    .json(new ApiResponse(200, problem, "Problem adopted successfully"));
});

const abandonProblem = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const userTeamIds = await Team.distinct("_id", {
    $or: [{ leader: req.user._id }, { teamMembers: req.user._id }],
  });

  const hasActiveProject = await Project.exists({
    problem: problemId,
    status: { $ne: "cancelled" },
    $or: [
      { createdBy: req.user._id },
      ...(userTeamIds.length > 0 ? [{ team: { $in: userTeamIds } }] : []),
    ],
  });
  if (hasActiveProject) {
    throw new ApiError(409, "Cannot abandon a problem that already has an active project");
  }

  const existing = await Problem.findOne({
    _id: problemId,
    isDeleted: false,
    $or: [
      { isAdopted: true, adoptedBy: req.user._id },
      { "adoptions.user": req.user._id },
    ],
  }).select("title isAdopted adoptedBy adoptedAt adoptions");

  if (!existing) {
    throw new ApiError(404, "Adopted problem not found");
  }

  const remainingAdoptions = (existing.adoptions || []).filter(
    (a) => String(a.user) !== String(req.user._id)
  );
  const nextPrimary = remainingAdoptions[0] || null;
  const stillAdopted = remainingAdoptions.length > 0;

  const update = stillAdopted
    ? {
        $set: {
          adoptions: remainingAdoptions,
          isAdopted: true,
          adoptedBy: nextPrimary.user,
          adoptedAt: nextPrimary.adoptedAt || new Date(),
        },
      }
    : {
        $set: { adoptions: [], isAdopted: false },
        $unset: { adoptedBy: "", adoptedAt: "" },
      };

  const problem = await Problem.findByIdAndUpdate(problemId, update, {
    new: true,
  }).select("title isAdopted adoptions");

  invalidateRecommendationCache(req.user._id);

  return res
    .status(200)
    .json(new ApiResponse(200, problem, "Problem abandoned successfully"));
});

const createProject = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const {
    teamId, problemId, projectName, projectDescription,
    objective, expectedSolution, technologies, estimatedDuration,
  } = req.body ?? {};

  if (!mongoose.Types.ObjectId.isValid(teamId) || !mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Valid teamId and problemId are required");
  }

  for (const [field, value] of Object.entries({ projectName, objective, expectedSolution })) {
    if (typeof value !== "string" || !value.trim()) {
      throw new ApiError(400, `${field} is required`);
    }
  }

  if (!Array.isArray(technologies)) {
    throw new ApiError(400, "technologies must be an array");
  }
  const cleanTechnologies = technologies.map((t) => String(t).trim()).filter(Boolean);
  if (cleanTechnologies.length === 0) {
    throw new ApiError(400, "At least one technology is required");
  }

  let duration;
  if (estimatedDuration !== undefined && estimatedDuration !== null && estimatedDuration !== "") {
    duration = Number(estimatedDuration);
    if (!Number.isFinite(duration) || duration < 1) {
      throw new ApiError(400, "estimatedDuration must be a number of at least 1");
    }
  }

  // Caller must be a member of the team, non-members get a 404
  const team = await Team.findOne({ _id: teamId, teamMembers: req.user._id }).select("teamMembers");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const problem = await Problem.findOne({
    _id: problemId,
    isDeleted: false,
    isRejected: { $ne: true },
    verificationStatus: "verified",
  }).select("isAdopted adoptedBy adoptions resolutionStatus");
  if (!problem) {
    throw new ApiError(404, "Problem not found");
  }

  // The problem must have been adopted by someone on this team
  const teamMemberSet = new Set(team.teamMembers.map((id) => String(id)));
  const adoptedByTeamMember =
    (problem.adoptions || []).some((a) => teamMemberSet.has(String(a.user))) ||
    (problem.isAdopted && problem.adoptedBy && teamMemberSet.has(String(problem.adoptedBy)));
  if (!adoptedByTeamMember) {
    throw new ApiError(409, "This problem must be adopted by a member of your team first");
  }

  let project;
  try {
    project = await Project.create({
      projectName: projectName.trim(),
      projectDescription: typeof projectDescription === "string" ? projectDescription.trim() : undefined,
      objective: objective.trim(),
      expectedSolution: expectedSolution.trim(),
      technologies: cleanTechnologies,
      estimatedDuration: duration,
      problem: problem._id,
      team: team._id,
      createdBy: req.user._id,
    });
  } catch (err) {
    if (err.code === 11000) {
      throw new ApiError(409, "Your team already has a project for this problem");
    }
    throw err;
  }

  if (problem.resolutionStatus === "open") {
    await Problem.findByIdAndUpdate(problem._id, {
      $set: { resolutionStatus: "in_progress" },
    }).catch(() => {});
  }
  invalidateRecommendationCache(req.user._id);

  return res
    .status(201)
    .json(new ApiResponse(201, project, "Project created successfully"));
});

const getMyProjects = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 50);

  const teamIds = await Team.distinct("_id", { teamMembers: req.user._id });
  const filter = { team: { $in: teamIds } };

  const [projects, total] = await Promise.all([
    Project.find(filter)
      .select("projectName projectDescription status technologies estimatedDuration problem team createdAt")
      .populate("problem", "title category severity urgency problemPhoto")
      .populate("team", "name")
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Project.countDocuments(filter),
  ]);

  const projectTeamIds = [
    ...new Set(projects.map((p) => p.team?._id || p.team).filter(Boolean).map(String)),
  ];

  const mentorByTeam = new Map();
  if (projectTeamIds.length > 0) {
    const [reqDocs, legacyFaculties] = await Promise.all([
      MentorshipRequest.find({
        team: { $in: projectTeamIds },
        status: { $in: ["pending", "accepted"] },
      })
        .select("faculty team status")
        .lean(),
      FacultyProfile.find({
        requestedBy: { $in: projectTeamIds },
        isRequested: true,
      })
        .select(
          "institution department designation expertise mentorshipAreas isRequestAccepted requestedBy"
        )
        .lean(),
    ]);

    const reqFacultyIds = reqDocs.map((r) => r.faculty).filter(Boolean);
    const allFacultyIds = [
      ...new Set([
        ...reqFacultyIds.map(String),
        ...legacyFaculties.map((f) => String(f._id)),
      ]),
    ];

    const [facultyDocs, baseProfiles] = allFacultyIds.length
      ? await Promise.all([
          FacultyProfile.find({ _id: { $in: allFacultyIds } })
            .select("institution department designation expertise mentorshipAreas")
            .lean(),
          Profile.find({
            $or: [
              { roleProfile: { $in: allFacultyIds }, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
              { faculty_profile: { $in: allFacultyIds } },
            ],
          })
            .select("user roleProfile faculty_profile profilePhoto bio")
            .populate("user", "fullname username email")
            .lean(),
        ])
      : [[], []];

    const facultyById = new Map(facultyDocs.map((f) => [String(f._id), f]));
    const profileByFaculty = new Map(
      baseProfiles.map((bp) => [String(bp.roleProfile || bp.faculty_profile), bp])
    );

    const setTeamMentor = (tid, f, status) => {
      if (!f) return;
      const bp = profileByFaculty.get(String(f._id));
      mentorByTeam.set(String(tid), {
        status,
        mentor: {
          _id: f._id,
          institution: f.institution,
          department: f.department,
          designation: f.designation,
          expertise: f.expertise || [],
          mentorshipAreas: f.mentorshipAreas || [],
          profilePhoto: bp?.profilePhoto ?? null,
          bio: bp?.bio ?? null,
          user: bp?.user ?? null,
        },
      });
    };

    for (const f of legacyFaculties) {
      setTeamMentor(f.requestedBy, f, f.isRequestAccepted ? "accepted" : "pending");
    }
    for (const r of reqDocs) {
      setTeamMentor(r.team, facultyById.get(String(r.faculty)), r.status);
    }
  }

  const enrichedProjects = projects.map((p) => {
    const tid = String(p.team?._id || p.team || "");
    const mInfo = mentorByTeam.get(tid);
    return {
      ...p,
      mentorStatus: mInfo?.status || "none",
      mentor: mInfo?.mentor || null,
    };
  });

  const totalPages = Math.ceil(total / limit);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        projects: enrichedProjects,
        pagination: { total, page, limit, totalPages, hasNextPage: page < totalPages, hasPrevPage: page > 1 },
      },
      "Projects fetched successfully"
    )
  );
});

const enrichTeamMembers = async (members = []) => {
  const userIds = members.map((m) => m?._id).filter(Boolean);
  if (userIds.length === 0) return members;

  const profiles = await Profile.find({ user: { $in: userIds } })
    .select("user profilePhoto bio roleProfile roleProfileModel student_profile")
    .lean();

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

  return members.map((m) => {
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
  });
};

const getProject = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { projectId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const teamIds = await Team.distinct("_id", { teamMembers: req.user._id });

  const project = await Project.findOne({ _id: projectId, team: { $in: teamIds } })
    .populate("problem", "title category severity urgency location locationType problemPhoto")
    .populate({
      path: "team",
      select: "name description leader teamMembers maxMembers",
      populate: [
        { path: "leader", select: "username fullname email role" },
        { path: "teamMembers", select: "username fullname email role" },
      ],
    })
    .populate("createdBy", "username fullname")
    .lean();

  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  if (project.team && Array.isArray(project.team.teamMembers)) {
    project.team.teamMembers = await enrichTeamMembers(project.team.teamMembers);
  }

  return res
    .status(200)
    .json(new ApiResponse(200, project, "Project fetched successfully"));
});

const updateProject = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { projectId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const body = req.body ?? {};
  const updatedFields = {};

  for (const field of ["projectName", "objective", "expectedSolution"]) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || !value.trim()) {
      throw new ApiError(400, `${field} cannot be empty`);
    }
    updatedFields[field] = value.trim();
  }

  if (body.projectDescription !== undefined) {
    if (typeof body.projectDescription !== "string") {
      throw new ApiError(400, "projectDescription must be a string");
    }
    updatedFields.projectDescription = body.projectDescription.trim();
  }

  if (body.technologies !== undefined) {
    if (!Array.isArray(body.technologies)) {
      throw new ApiError(400, "technologies must be an array");
    }
    const clean = body.technologies.map((t) => String(t).trim()).filter(Boolean);
    if (clean.length === 0) {
      throw new ApiError(400, "At least one technology is required");
    }
    updatedFields.technologies = clean;
  }

  if (body.estimatedDuration !== undefined) {
    const n = Number(body.estimatedDuration);
    if (body.estimatedDuration === null || body.estimatedDuration === "" || !Number.isFinite(n) || n < 1) {
      throw new ApiError(400, "estimatedDuration must be a number of at least 1");
    }
    updatedFields.estimatedDuration = n;
  }

  if (Object.keys(updatedFields).length === 0) {
    throw new ApiError(400, "Provide at least one field to update");
  }

  const teamIds = await Team.distinct("_id", { teamMembers: req.user._id });

  const project = await Project.findOneAndUpdate(
    { _id: projectId, team: { $in: teamIds } },
    { $set: updatedFields },
    { new: true, runValidators: true }
  );

  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, project, "Project updated successfully"));
});

const deleteProject = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { projectId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const teamIds = await Team.distinct("_id", { leader: req.user._id });

  const project = await Project.findOneAndDelete({
    _id: projectId,
    team: { $in: teamIds },
  }).select("_id");

  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { projectId }, "Project deleted successfully"));
});

const findMentor = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId } = req.params;
  const { projectId } = req.query;

  if (!mongoose.Types.ObjectId.isValid(teamId)) {
    throw new ApiError(400, "Invalid team id");
  }
  if (projectId !== undefined && (typeof projectId !== "string" || !mongoose.Types.ObjectId.isValid(projectId))) {
    throw new ApiError(400, "Invalid project id");
  }

  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 30);
  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const asString = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

  // Any member or leader of the team can look for a mentor
  const team = await Team.findOne({
    _id: teamId,
    $or: [{ leader: req.user._id }, { teamMembers: req.user._id }],
  }).select("leader");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const projectFilter = { team: team._id };
  if (projectId) projectFilter._id = projectId;

  const projects = await Project.find(projectFilter)
    .select("technologies problem")
    .populate("problem", "category subCategory skills")
    .lean();

  if (projectId && projects.length === 0) {
    throw new ApiError(404, "Project not found");
  }

  // Problems adopted by the leader
  const adoptedProblems = projectId
    ? []
    : await Problem.find({ adoptedBy: team.leader, isAdopted: true, isDeleted: false })
        .select("category subCategory skills")
        .lean();

  // Build search keywords from projects and problems
  const keywordSet = new Set();
  const addKeyword = (v) => {
    if (typeof v !== "string") return;
    const k = v.replace(/_/g, " ").trim().toLowerCase();
    if (k && k !== "other") keywordSet.add(k);
  };
  const addProblem = (p) => {
    if (!p) return;
    addKeyword(p.category);
    (p.subCategory ?? []).forEach(addKeyword);
    (p.skills ?? []).forEach(addKeyword);
  };

  projects.forEach((pr) => {
    (pr.technologies ?? []).forEach(addKeyword);
    addProblem(pr.problem);
  });
  adoptedProblems.forEach(addProblem);

  const keywords = [...keywordSet].slice(0, 30);
  const matchers = keywords.map((k) => ({
    keyword: k,
    regex: new RegExp(k.length < 4 ? `\\b${escapeRegex(k)}\\b` : escapeRegex(k), "i"),
  }));
  const regexes = matchers.map((m) => m.regex);

  const userTeamIds = await Team.distinct("_id", {
    $or: [{ leader: req.user._id }, { teamMembers: req.user._id }],
  });

  const existingRequestedFacultyIds = userTeamIds.length
    ? await MentorshipRequest.distinct("faculty", {
        team: { $in: userTeamIds },
        status: { $in: ["pending", "accepted"] },
      })
    : [];

  const facultyFilter = {
    verificationStatus: { $ne: "rejected" },
    $nor: [{ isRequested: true, requestedBy: { $in: userTeamIds } }],
    ...(existingRequestedFacultyIds.length > 0
      ? { _id: { $nin: existingRequestedFacultyIds } }
      : {}),
  };

  const availableOnly = String(req.query.availableOnly) === "true";

  const department = asString(req.query.department);
  if (department) {
    facultyFilter.department = new RegExp(escapeRegex(department), "i");
  }

  const institution = asString(req.query.institution);
  if (institution) {
    facultyFilter.institution = new RegExp(escapeRegex(institution), "i");
  }

  const expertise = asString(req.query.expertise);
  if (expertise) {
    const expRegexes = expertise
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => new RegExp(escapeRegex(s), "i"));
    if (expRegexes.length > 0) {
      facultyFilter.$and = facultyFilter.$and || [];
      facultyFilter.$and.push({
        $or: [
          { expertise: { $in: expRegexes } },
          { mentorshipAreas: { $in: expRegexes } },
          { researchInterests: { $in: expRegexes } },
        ],
      });
    }
  }

  const search = asString(req.query.search);
  if (search) {
    const searchPattern = new RegExp(escapeRegex(search), "i");
    const matchingUsers = await User.find({
      role: "faculty",
      isActive: { $ne: false },
      $or: [{ fullname: searchPattern }, { username: searchPattern }, { email: searchPattern }],
    })
      .select("_id")
      .lean();

    const matchingProfiles = await Profile.find({
      $and: [
        {
          $or: [
            { roleProfileModel: ROLE_PROFILE_MODEL.faculty, roleProfile: { $exists: true } },
            { faculty_profile: { $exists: true, $ne: null } },
          ],
        },
        {
          $or: [
            { user: { $in: matchingUsers.map((u) => u._id) } },
            { name: searchPattern },
          ],
        },
      ],
    })
      .select("roleProfile faculty_profile")
      .lean();

    const matchedFacultyIds = matchingProfiles
      .map((p) => p.roleProfile || p.faculty_profile)
      .filter(Boolean);

    facultyFilter.$and = facultyFilter.$and || [];
    facultyFilter.$and.push({
      $or: [
        ...(matchedFacultyIds.length > 0 ? [{ _id: { $in: matchedFacultyIds } }] : []),
        { institution: searchPattern },
        { department: searchPattern },
        { designation: searchPattern },
        { expertise: searchPattern },
        { researchInterests: searchPattern },
        { mentorshipAreas: searchPattern },
        { subjects: searchPattern },
      ],
    });
  }

  const candidates = await FacultyProfile.find(facultyFilter)
    .select(
      "institution department designation qualifications expertise researchInterests subjects mentorshipAreas experience availability maxTeams linkedin profileUrl verificationStatus"
    )
    .sort({ experience: -1 })
    .limit(200)
    .lean();

  const candidateIds = candidates.map((f) => f._id);
  const [baseProfiles, activeCountMap] = await Promise.all([
    Profile.find({
      $or: [
        { roleProfile: { $in: candidateIds }, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
        { faculty_profile: { $in: candidateIds } },
      ],
    })
      .select("user roleProfile faculty_profile profilePhoto bio name")
      .populate("user", "username fullname isActive")
      .lean(),
    getActiveTeamCountMapForFaculties(candidateIds),
  ]);

  const profileByFaculty = new Map(
    baseProfiles.map((p) => [String(p.roleProfile || p.faculty_profile), p])
  );
  const fieldWeights = { mentorshipAreas: 3, expertise: 2, researchInterests: 2, subjects: 1 };

  const rankedAll = candidates
    .filter((f) => {
      const bp = profileByFaculty.get(String(f._id));
      if (bp?.user && bp.user.isActive === false) return false;
      if (availableOnly) {
        const activeCount = activeCountMap.get(String(f._id))?.size || 0;
        const maxTeams = getFacultyMaxTeams(f);
        return activeCount < maxTeams;
      }
      return true;
    })
    .map((f) => {
      const matchedOn = new Set();
      let matchScore = 0;
      for (const [field, weight] of Object.entries(fieldWeights)) {
        const values = f[field] ?? [];
        for (const { keyword, regex } of matchers) {
          if (values.some((v) => regex.test(v))) {
            matchScore += weight;
            matchedOn.add(keyword);
          }
        }
      }
      const bp = profileByFaculty.get(String(f._id));
      const user = bp?.user
        ? { _id: bp.user._id, username: bp.user.username, fullname: bp.user.fullname }
        : null;
      const activeTeamCount = activeCountMap.get(String(f._id))?.size || 0;
      const maxTeams = getFacultyMaxTeams(f);
      const remainingCapacity = Math.max(0, maxTeams - activeTeamCount);
      return {
        ...f,
        maxTeams,
        activeTeamCount,
        remainingCapacity,
        isAvailableForMentoring: remainingCapacity > 0,
        matchScore,
        matchedOn: [...matchedOn],
        profilePhoto: bp?.profilePhoto ?? null,
        bio: bp?.bio ?? null,
        user,
      };
    })
    .sort(
      (a, b) =>
        b.matchScore - a.matchScore ||
        Number(b.isAvailableForMentoring) - Number(a.isAvailableForMentoring) ||
        (b.experience ?? 0) - (a.experience ?? 0)
    );

  const total = rankedAll.length;
  const totalPages = Math.ceil(total / limit);
  const mentors = rankedAll.slice((page - 1) * limit, page * limit);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        keywords,
        mentors,
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      },
      "Mentors fetched successfully"
    )
  );
});

const sendMentorRequest = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { teamId, facultyId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId) || !mongoose.Types.ObjectId.isValid(facultyId)) {
    throw new ApiError(400, "Invalid team or faculty id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id name");
  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const teamAlreadyRequested = await getTeamMentorshipRecord(team._id);
  if (teamAlreadyRequested) {
    throw new ApiError(409, "Your team already has a pending or accepted mentor request");
  }

  const baseProfile = await Profile.findOne({
    $or: [
      { roleProfile: facultyId, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
      { faculty_profile: facultyId },
    ],
  })
    .select("user")
    .populate("user", "isActive")
    .lean();

  if (baseProfile?.user && baseProfile.user.isActive === false) {
    throw new ApiError(404, "Mentor not found");
  }

  const faculty = await FacultyProfile.findOne({
    _id: facultyId,
    verificationStatus: { $ne: "rejected" },
  })
    .select("institution department designation maxTeams")
    .lean();

  if (!faculty) {
    throw new ApiError(404, "Mentor not found");
  }

  const activeTeamIds = await getActiveMentorshipTeamIdsForFaculty(faculty._id);
  const maxTeams = getFacultyMaxTeams(faculty);
  if (activeTeamIds.length >= maxTeams) {
    throw new ApiError(
      409,
      `This mentor has reached their mentorship capacity (${activeTeamIds.length}/${maxTeams} teams)`
    );
  }

  const existingPairRequest = await MentorshipRequest.findOne({
    faculty: faculty._id,
    team: team._id,
    status: { $in: ["pending", "accepted"] },
  });
  if (existingPairRequest) {
    throw new ApiError(409, "Your team already has an active or pending request with this mentor");
  }

  const requestDoc = await MentorshipRequest.create({
    faculty: faculty._id,
    team: team._id,
    requestedBy: req.user._id,
    status: "pending",
  });

  const facultyUserId = await getFacultyUserId(faculty._id);
  if (facultyUserId) {
    await notifyUsers({
      recipientIds: [facultyUserId],
      senderId: req.user._id,
      type: "mentorship_request",
      title: "New Mentorship Request",
      message: `Team "${team.name}" has requested you as their faculty mentor.`,
      relatedModel: "Team",
      relatedId: team._id,
      sendEmail: true,
      emailSubject: `New Mentorship Request from ${team.name}`,
    });
  }

  return res
    .status(201)
    .json(new ApiResponse(201, requestDoc, "Mentor request sent successfully"));
});

const cancelMentorshipRequest = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { teamId, facultyId } = req.params;
  if (!mongoose.isValidObjectId(teamId) || !mongoose.isValidObjectId(facultyId)) {
    throw new ApiError(400, "Invalid team or faculty id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id name");
  if (!team) {
    throw new ApiError(404, "Team not found, or you are not its leader");
  }

  const cancelledDoc = await MentorshipRequest.findOneAndUpdate(
    { faculty: facultyId, team: team._id, status: "pending" },
    { $set: { status: "cancelled", endedAt: new Date() } },
    { new: true }
  );

  let targetFacultyId = cancelledDoc?.faculty;
  let responsePayload = cancelledDoc;

  if (!cancelledDoc) {
    const faculty = await FacultyProfile.findOneAndUpdate(
      {
        _id: facultyId,
        requestedBy: team._id,
        isRequested: true,
        isRequestAccepted: false,
      },
      {
        $set: { isRequested: false },
        $unset: { requestedBy: "" },
      },
      { new: true }
    ).select("institution department designation isRequested");

    if (!faculty) {
      throw new ApiError(404, "No pending request found for this faculty");
    }
    targetFacultyId = faculty._id;
    responsePayload = faculty;
  }

  const facultyUserId = await getFacultyUserId(targetFacultyId);
  if (facultyUserId) {
    await notifyUsers({
      recipientIds: [facultyUserId],
      senderId: req.user._id,
      type: "mentorship_cancelled",
      title: "Mentorship Request Cancelled",
      message: `Team "${team.name}" cancelled their mentorship request.`,
      relatedModel: "Team",
      relatedId: team._id,
      sendEmail: true,
      emailSubject: `Mentorship Request Cancelled by ${team.name}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, responsePayload, "Mentorship request cancelled successfully"));
});

const removeTeamMentor = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { teamId } = req.params;
  if (!mongoose.isValidObjectId(teamId)) {
    throw new ApiError(400, "Invalid team id");
  }

  const team = await Team.findOne({ _id: teamId, leader: req.user._id }).select("_id name");
  if (!team) {
    throw new ApiError(404, "Team not found, or you are not its leader");
  }

  const endedDoc = await MentorshipRequest.findOneAndUpdate(
    { team: team._id, status: "accepted" },
    { $set: { status: "ended", endedAt: new Date() } },
    { new: true }
  );

  let targetFacultyId = endedDoc?.faculty;

  if (!endedDoc) {
    const faculty = await FacultyProfile.findOneAndUpdate(
      {
        requestedBy: team._id,
        isRequested: true,
        isRequestAccepted: true,
      },
      {
        $set: { isRequested: false, isRequestAccepted: false },
        $unset: { requestedBy: "" },
      },
      { new: true }
    ).select("_id institution department designation");

    if (!faculty) {
      throw new ApiError(404, "No active mentor found for this team");
    }
    targetFacultyId = faculty._id;
  }

  const facultyUserId = await getFacultyUserId(targetFacultyId);
  if (facultyUserId) {
    await notifyUsers({
      recipientIds: [facultyUserId],
      senderId: req.user._id,
      type: "mentorship_cancelled",
      title: "Mentorship Ended by Team",
      message: `Team "${team.name}" ended their mentorship with you.`,
      relatedModel: "Team",
      relatedId: team._id,
      sendEmail: true,
      emailSubject: `Mentorship Ended by ${team.name}`,
    });
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { teamId: team._id, facultyId: targetFacultyId }, "Team mentor removed successfully"));
});

const getTeamMentor = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorized access");
  }

  const { teamId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(teamId)) {
    throw new ApiError(400, "Invalid team id");
  }

  const team = await Team.findOne({
    _id: teamId,
    $or: [{ leader: req.user._id }, { teamMembers: req.user._id }],
  }).select("_id name");

  if (!team) {
    throw new ApiError(404, "Team not found");
  }

  const record = await getTeamMentorshipRecord(team._id);
  if (!record || !record.facultyId) {
    return res
      .status(200)
      .json(new ApiResponse(200, { status: "none", mentor: null }, "No mentor assigned or requested"));
  }

  const [faculty, baseProfile, activeTeamIds] = await Promise.all([
    FacultyProfile.findById(record.facultyId)
      .select("institution department designation expertise mentorshipAreas maxTeams updatedAt")
      .lean(),
    Profile.findOne({
      $or: [
        { roleProfile: record.facultyId, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
        { faculty_profile: record.facultyId },
      ],
    })
      .select("user profilePhoto bio")
      .populate("user", "fullname username email")
      .lean(),
    getActiveMentorshipTeamIdsForFaculty(record.facultyId),
  ]);

  if (!faculty) {
    return res
      .status(200)
      .json(new ApiResponse(200, { status: "none", mentor: null }, "No mentor assigned or requested"));
  }

  const maxTeams = getFacultyMaxTeams(faculty);
  const activeTeamCount = activeTeamIds.length;

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        status: record.status,
        mentor: {
          ...faculty,
          maxTeams,
          activeTeamCount,
          remainingCapacity: Math.max(0, maxTeams - activeTeamCount),
          profilePhoto: baseProfile?.profilePhoto ?? null,
          bio: baseProfile?.bio ?? null,
          user: baseProfile?.user ?? null,
        },
      },
      "Team mentor status fetched successfully"
    )
  );
});

const viewFacultyProfile = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { facultyId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(facultyId)) {
    throw new ApiError(400, "Invalid faculty id");
  }

  const faculty = await FacultyProfile.findOne({
    _id: facultyId,
    verificationStatus: { $ne: "rejected" },
  })
    .select(
      "institution department designation qualifications expertise researchInterests subjects mentorshipAreas experience availability maxTeams linkedin profileUrl verificationStatus"
    )
    .lean();

  if (!faculty) {
    throw new ApiError(404, "Faculty not found");
  }

  const [baseProfile, activeTeamIds] = await Promise.all([
    Profile.findOne({
      $or: [
        { roleProfile: faculty._id, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
        { faculty_profile: faculty._id },
      ],
    })
      .select("user profilePhoto bio name")
      .populate("user", "username fullname isActive")
      .lean(),
    getActiveMentorshipTeamIdsForFaculty(faculty._id),
  ]);

  if (baseProfile?.user && baseProfile.user.isActive === false) {
    throw new ApiError(404, "Faculty not found");
  }

  const mentoredTeams = activeTeamIds.length
    ? await Team.find({ _id: { $in: activeTeamIds } })
        .select("name description maxMembers")
        .lean()
    : [];

  const user = baseProfile?.user
    ? {
        _id: baseProfile.user._id,
        username: baseProfile.user.username,
        fullname: baseProfile.user.fullname,
      }
    : null;

  const maxTeams = getFacultyMaxTeams(faculty);
  const activeTeamCount = activeTeamIds.length;
  const remainingCapacity = Math.max(0, maxTeams - activeTeamCount);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        ...faculty,
        maxTeams,
        activeTeamCount,
        remainingCapacity,
        mentoredTeams,
        profilePhoto: baseProfile?.profilePhoto ?? null,
        bio: baseProfile?.bio ?? null,
        user,
        isAvailableForMentoring: remainingCapacity > 0,
      },
      "Faculty profile fetched successfully"
    )
  );
});
const shareProjectProgress = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { projectId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(projectId)) {
    throw new ApiError(400, "Invalid project id");
  }

  const {
    title, description, percentComplete,
    completedMilestones, challenges, nextSteps, attachments,
  } = req.body ?? {};

  for (const [field, value] of Object.entries({ title, description })) {
    if (typeof value !== "string" || !value.trim()) {
      throw new ApiError(400, `${field} is required`);
    }
  }

  let percent;
  if (percentComplete !== undefined && percentComplete !== null && percentComplete !== "") {
    percent = Number(percentComplete);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
      throw new ApiError(400, "percentComplete must be a number between 0 and 100");
    }
  }

  if (completedMilestones !== undefined && !Array.isArray(completedMilestones)) {
    throw new ApiError(400, "completedMilestones must be an array");
  }

  let cleanAttachments = [];
  if (attachments !== undefined) {
    if (!Array.isArray(attachments)) {
      throw new ApiError(400, "attachments must be an array of { name, url, publicId }");
    }
    cleanAttachments = attachments
      .filter((a) => a && typeof a.url === "string" && a.url.trim())
      .map((a) => ({
        name: typeof a.name === "string" ? a.name.trim() : undefined,
        url: a.url.trim(),
        publicId: typeof a.publicId === "string" ? a.publicId.trim() : undefined,
      }));
  }

  const teamIds = await Team.distinct("_id", { teamMembers: req.user._id });
  const project = await Project.findOne({ _id: projectId, team: { $in: teamIds } }).select("team");
  if (!project) {
    throw new ApiError(404, "Project not found");
  }

  const update = await ProgressUpdate.create({
    project: project._id,
    team: project.team,
    postedBy: req.user._id,
    title: title.trim(),
    description: description.trim(),
    percentComplete: percent,
    completedMilestones: (completedMilestones ?? []).map((m) => String(m).trim()).filter(Boolean),
    challenges: typeof challenges === "string" ? challenges.trim() : undefined,
    nextSteps: typeof nextSteps === "string" ? nextSteps.trim() : undefined,
    attachments: cleanAttachments,
  });

  const mentorUserId = await getTeamMentorUserId(project.team);
  if (mentorUserId) {
    await notifyUsers({
      recipientIds: [mentorUserId],
      senderId: req.user._id,
      type: "project_progress",
      title: "New Project Progress Update",
      message: `${req.user.fullname || "A student"} posted a progress update${percent !== undefined ? ` (${percent}% complete)` : ""}.`,
      relatedModel: "Project",
      relatedId: project._id,
    });
  }

  return res
    .status(201)
    .json(new ApiResponse(201, update, "Progress shared successfully"));
});

const findStudents = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 12, 1), 50);
  const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const asString = (v) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

  const search = asString(req.query.search);
  const department = asString(req.query.department);
  const college = asString(req.query.college);
  const skillsParam = asString(req.query.skills);

  const studentProfileFilter = {};
  if (department) {
    studentProfileFilter.department = new RegExp(escapeRegex(department), "i");
  }
  if (college) {
    studentProfileFilter.college = new RegExp(escapeRegex(college), "i");
  }
  if (skillsParam) {
    const skillRegexes = skillsParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => new RegExp(escapeRegex(s), "i"));
    if (skillRegexes.length > 0) {
      studentProfileFilter["skills.name"] = { $in: skillRegexes };
    }
  }

  const hasProfileFilters = Object.keys(studentProfileFilter).length > 0;
  let constrainedUserIds = null;

  if (hasProfileFilters || search) {
    const spQuery = { ...studentProfileFilter };
    if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      spQuery.$or = [
        { college: pattern },
        { department: pattern },
        { degree: pattern },
        { "skills.name": pattern },
        { interests: pattern },
        { preferredDomains: pattern },
      ];
    }

    const matchedStudentProfiles = await StudentProfile.find(spQuery).select("_id").lean();
    const matchedSpIds = matchedStudentProfiles.map((sp) => sp._id);

    const profileUserIds = matchedSpIds.length
      ? await Profile.distinct("user", {
          $or: [
            { roleProfile: { $in: matchedSpIds }, roleProfileModel: ROLE_PROFILE_MODEL.student },
            { student_profile: { $in: matchedSpIds } },
          ],
        })
      : [];

    if (hasProfileFilters && !search) {
      constrainedUserIds = profileUserIds;
    } else if (search) {
      const pattern = new RegExp(escapeRegex(search), "i");
      const userFilter = {
        _id: { $ne: req.user._id },
        role: "student",
        isActive: { $ne: false },
        $or: [
          { fullname: pattern },
          { username: pattern },
          { email: pattern },
          ...(profileUserIds.length > 0 ? [{ _id: { $in: profileUserIds } }] : []),
        ],
      };
      const matchedUsers = await User.find(userFilter).select("_id").lean();
      if (hasProfileFilters) {
        const spSet = new Set(profileUserIds.map(String));
        constrainedUserIds = matchedUsers
          .map((u) => u._id)
          .filter((id) => spSet.has(String(id)));
      } else {
        constrainedUserIds = matchedUsers.map((u) => u._id);
      }
    }
  }

  const userQuery = {
    _id: constrainedUserIds ? { $in: constrainedUserIds, $ne: req.user._id } : { $ne: req.user._id },
    role: "student",
    isActive: { $ne: false },
  };

  const [users, total] = await Promise.all([
    User.find(userQuery)
      .select("fullname username email createdAt")
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    User.countDocuments(userQuery),
  ]);

  const userIds = users.map((u) => u._id);

  const [profiles, teams] = await Promise.all([
    Profile.find({ user: { $in: userIds } })
      .select("user profilePhoto bio name roleProfile roleProfileModel student_profile")
      .lean(),
    Team.find({
      $or: [{ leader: { $in: userIds } }, { teamMembers: { $in: userIds } }],
    })
      .select("name description maxMembers leader teamMembers")
      .lean(),
  ]);

  const spIds = profiles
    .map((p) =>
      p.roleProfileModel === ROLE_PROFILE_MODEL.student
        ? p.roleProfile || p.student_profile
        : p.student_profile
    )
    .filter(Boolean);

  const studentProfiles = spIds.length
    ? await StudentProfile.find({ _id: { $in: spIds } })
        .select("studentId college department degree currentYear currentSemester graduationYear skills interests preferredDomains github linkedin portfolio")
        .lean()
    : [];

  const spMap = new Map(studentProfiles.map((sp) => [String(sp._id), sp]));
  const profileMap = new Map(profiles.map((p) => [String(p.user), p]));

  const teamsByUser = new Map();
  for (const t of teams) {
    const memberIds = new Set([String(t.leader), ...(t.teamMembers || []).map(String)]);
    const summary = {
      _id: t._id,
      name: t.name,
      description: t.description || "",
      maxMembers: t.maxMembers,
      memberCount: (t.teamMembers || []).length,
      leader: t.leader,
    };
    for (const uid of memberIds) {
      if (!teamsByUser.has(uid)) teamsByUser.set(uid, []);
      teamsByUser.get(uid).push({
        ...summary,
        isLeader: String(t.leader) === uid,
      });
    }
  }

  const students = users.map((u) => {
    const bp = profileMap.get(String(u._id));
    const spId =
      bp?.roleProfileModel === ROLE_PROFILE_MODEL.student
        ? bp?.roleProfile || bp?.student_profile
        : bp?.student_profile;
    const sp = spId ? spMap.get(String(spId)) || null : null;
    return {
      _id: u._id,
      fullname: u.fullname,
      username: u.username,
      email: u.email,
      profilePhoto: bp?.profilePhoto ?? null,
      bio: bp?.bio ?? null,
      studentProfile: sp,
      teams: teamsByUser.get(String(u._id)) || [],
    };
  });

  const totalPages = Math.ceil(total / limit);

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        students,
        pagination: {
          total,
          page,
          limit,
          totalPages,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      },
      "Students fetched successfully"
    )
  );
});

const viewStudentProfile = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { studentUserId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(studentUserId)) {
    throw new ApiError(400, "Invalid student id");
  }

  const user = await User.findOne({
    _id: studentUserId,
    role: "student",
    isActive: { $ne: false },
  })
    .select("fullname username email role createdAt")
    .lean();

  if (!user) {
    throw new ApiError(404, "Student not found");
  }

  const [baseProfile, teams] = await Promise.all([
    Profile.findOne({ user: user._id })
      .select("name profilePhoto bio roleProfile roleProfileModel student_profile")
      .lean(),
    Team.find({
      $or: [{ leader: user._id }, { teamMembers: user._id }],
    })
      .select("name description maxMembers leader teamMembers")
      .lean(),
  ]);

  const spId =
    baseProfile?.roleProfileModel === ROLE_PROFILE_MODEL.student
      ? baseProfile?.roleProfile || baseProfile?.student_profile
      : baseProfile?.student_profile;

  const studentProfile = spId ? await StudentProfile.findById(spId).lean() : null;

  const formattedTeams = teams.map((t) => ({
    _id: t._id,
    name: t.name,
    description: t.description || "",
    maxMembers: t.maxMembers,
    memberCount: (t.teamMembers || []).length,
    isLeader: String(t.leader) === String(user._id),
  }));

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        _id: user._id,
        fullname: user.fullname,
        username: user.username,
        email: user.email,
        createdAt: user.createdAt,
        profilePhoto: baseProfile?.profilePhoto ?? null,
        bio: baseProfile?.bio ?? null,
        studentProfile,
        teams: formattedTeams,
      },
      "Student profile fetched successfully"
    )
  );
});

const getProblemRecommendations = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const rawLimit = req.query.limit !== undefined ? Number(req.query.limit) : 5;
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 15) {
    throw new ApiError(400, "limit must be an integer between 1 and 15");
  }

  const forceRefresh = String(req.query.refresh).toLowerCase() === "true";

  const result = await getRecommendationsForStudent(req.user._id, {
    limit: rawLimit,
    forceRefresh,
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        recommendations: result.recommendations,
        meta: result.meta,
      },
      result.message
    )
  );
});

const submitRecommendationFeedback = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const { feedback } = req.body ?? {};
  const allowed = [...RECOMMENDATION_FEEDBACK_TYPES, "clear"];
  if (!allowed.includes(feedback)) {
    throw new ApiError(400, `feedback must be one of: ${allowed.join(", ")}`);
  }

  const result = await recordRecommendationFeedback(req.user._id, problemId, feedback);
  if (!result) {
    throw new ApiError(404, "Problem not found");
  }

  return res.status(200).json(
    new ApiResponse(
      200,
      { problemId, feedback: result.feedback || null },
      feedback === "clear"
        ? "Recommendation feedback cleared"
        : "Recommendation feedback saved"
    )
  );
});

export {browseProblems, savedProblem, unsaveProblem, getSavedProblems, adoptProblem, abandonProblem, createProject, getMyProjects, getProject, updateProject, deleteProject, findMentor, sendMentorRequest, cancelMentorshipRequest, removeTeamMentor, getTeamMentor, viewFacultyProfile, shareProjectProgress, findStudents, viewStudentProfile, getProblemRecommendations, submitRecommendationFeedback};