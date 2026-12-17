import { FacultyProfile } from "../models/faculty-profile.models.js";
import { MentorshipRequest } from "../models/mentorship-request.models.js";
import { Profile } from "../models/profile.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";

export const DEFAULT_MAX_TEAMS = 5;

export const getFacultyMaxTeams = (faculty) => {
  if (typeof faculty?.maxTeams === "number" && Number.isFinite(faculty.maxTeams) && faculty.maxTeams >= 0) {
    return faculty.maxTeams;
  }
  return DEFAULT_MAX_TEAMS;
};

/**
 * Returns all active (accepted) team ObjectIds for a FacultyProfile,
 * merging MentorshipRequest records and legacy FacultyProfile.requestedBy.
 */
export const getActiveMentorshipTeamIdsForFaculty = async (facultyProfileId) => {
  if (!facultyProfileId) return [];
  const [requests, faculty] = await Promise.all([
    MentorshipRequest.find({ faculty: facultyProfileId, status: "accepted" })
      .select("team")
      .lean(),
    FacultyProfile.findById(facultyProfileId)
      .select("isRequested isRequestAccepted requestedBy")
      .lean(),
  ]);

  const ids = new Map();
  for (const r of requests) {
    if (r.team) ids.set(String(r.team), r.team);
  }
  if (faculty?.isRequested && faculty?.isRequestAccepted && faculty?.requestedBy) {
    ids.set(String(faculty.requestedBy), faculty.requestedBy);
  }
  return [...ids.values()];
};

/**
 * Returns active mentored team ObjectIds for a faculty User._id.
 */
export const getMentoredTeamIdsForUser = async (userId) => {
  if (!userId) return [];
  const profile = await Profile.findOne({
    user: userId,
    roleProfileModel: ROLE_PROFILE_MODEL.faculty,
  })
    .select("roleProfile")
    .lean();
  if (!profile?.roleProfile) return [];
  return getActiveMentorshipTeamIdsForFaculty(profile.roleProfile);
};

/**
 * Returns a map of facultyProfileId -> Set of active team IDs (for batch discovery/analytics).
 */
export const getActiveTeamCountMapForFaculties = async (facultyIds = []) => {
  const map = new Map();
  const add = (fid, tid) => {
    if (!fid || !tid) return;
    const key = String(fid);
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(String(tid));
  };

  const filter = facultyIds.length ? { faculty: { $in: facultyIds }, status: "accepted" } : { status: "accepted" };
  const legacyFilter = facultyIds.length
    ? { _id: { $in: facultyIds }, isRequested: true, isRequestAccepted: true, requestedBy: { $ne: null } }
    : { isRequested: true, isRequestAccepted: true, requestedBy: { $ne: null } };

  const [reqs, legacyFaculties] = await Promise.all([
    MentorshipRequest.find(filter).select("faculty team").lean(),
    FacultyProfile.find(legacyFilter).select("_id requestedBy").lean(),
  ]);

  for (const r of reqs) add(r.faculty, r.team);
  for (const f of legacyFaculties) add(f._id, f.requestedBy);

  return map;
};

/**
 * Resolves the active or pending mentorship for a given team (MentorshipRequest + legacy fallback).
 */
export const getTeamMentorshipRecord = async (teamId) => {
  if (!teamId) return null;
  const reqDoc = await MentorshipRequest.findOne({
    team: teamId,
    status: { $in: ["pending", "accepted"] },
  })
    .sort({ createdAt: -1 })
    .lean();

  if (reqDoc) {
    return {
      requestId: reqDoc._id,
      facultyId: reqDoc.faculty,
      status: reqDoc.status,
      updatedAt: reqDoc.respondedAt || reqDoc.updatedAt || reqDoc.createdAt,
      isLegacy: false,
    };
  }

  const legacy = await FacultyProfile.findOne({
    requestedBy: teamId,
    isRequested: true,
  })
    .select("_id isRequestAccepted updatedAt")
    .lean();

  if (legacy) {
    return {
      requestId: null,
      facultyId: legacy._id,
      status: legacy.isRequestAccepted ? "accepted" : "pending",
      updatedAt: legacy.updatedAt,
      isLegacy: true,
    };
  }

  return null;
};
