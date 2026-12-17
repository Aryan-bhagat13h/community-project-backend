import { Notification } from "../models/notification.models.js";
import { User } from "../models/user.models.js";
import { Team } from "../models/team-models.js";
import { Profile } from "../models/profile.models.js";
import { FacultyProfile } from "../models/faculty-profile.models.js";
import { ROLE_PROFILE_MODEL } from "../models/role-profile.models.js";
import { getTeamMentorshipRecord } from "./mentorship.service.js";
import { sendEventMail } from "./mail.js";


export const getTeamRecipientIds = async (teamId) => {
  if (!teamId) return [];
  const team = await Team.findById(teamId).select("leader teamMembers").lean();
  if (!team) return [];
  const ids = [team.leader, ...(team.teamMembers || [])].filter(Boolean).map(String);
  return [...new Set(ids)];
};

export const getTeamMentorUserId = async (teamId) => {
  if (!teamId) return null;
  const record = await getTeamMentorshipRecord(teamId);
  if (!record || record.status !== "accepted" || !record.facultyId) return null;

  const profile = await Profile.findOne({
    $or: [
      { roleProfile: record.facultyId, roleProfileModel: ROLE_PROFILE_MODEL.faculty },
      { faculty_profile: record.facultyId },
    ],
  })
    .select("user")
    .lean();

  return profile?.user ? String(profile.user) : null;
};

export const getFacultyUserId = async (facultyProfileId) => {
  if (!facultyProfileId) return null;
  const profile = await Profile.findOne({
    roleProfile: facultyProfileId,
    roleProfileModel: ROLE_PROFILE_MODEL.faculty,
  })
    .select("user")
    .lean();
  return profile?.user ? String(profile.user) : null;
};

export const notifyUsers = async ({
  recipientIds = [],
  senderId,
  type = "general",
  title,
  message,
  relatedModel,
  relatedId,
  sendEmail = false,
  emailSubject,
  emailHtml,
}) => {
  const uniqueIds = [...new Set(recipientIds.filter(Boolean).map(String))].filter(
    (id) => !senderId || id !== String(senderId)
  );

  if (uniqueIds.length === 0) return [];

  const docs = uniqueIds.map((recipient) => ({
    recipient,
    ...(senderId ? { sender: senderId } : {}),
    type,
    title: String(title).trim().slice(0, 150),
    message: String(message).trim().slice(0, 1000),
    ...(relatedModel ? { relatedModel } : {}),
    ...(relatedId ? { relatedId } : {}),
  }));

  const created = await Notification.insertMany(docs);

  if (sendEmail && created.length > 0) {
    try {
      const users = await User.find({ _id: { $in: uniqueIds } })
        .select("_id email fullname")
        .lean();
      const emailByUserId = new Map(
        users.filter((u) => u.email).map((u) => [String(u._id), u.email])
      );
      const emailJobs = created
        .map((doc) => ({
          notificationId: doc._id,
          to: emailByUserId.get(String(doc.recipient)),
        }))
        .filter((job) => Boolean(job.to));

      if (emailJobs.length > 0) {
        const subject = emailSubject || title;
        const bodyHtml = emailHtml || `<p>${message}</p>`;
        const results = await Promise.allSettled(
          emailJobs.map((job) => sendEventMail(job.to, subject, title, bodyHtml))
        );
        const sentIds = emailJobs
          .filter((_, idx) => results[idx].status === "fulfilled")
          .map((job) => job.notificationId);

        if (sentIds.length > 0) {
          await Notification.updateMany(
            { _id: { $in: sentIds } },
            { $set: { emailSent: true } }
          );
        }
      }
    } catch {
      // Email delivery failures must not break primary API workflows
    }
  }

  return created;
};
