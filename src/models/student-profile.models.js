import mongoose, { Schema } from "mongoose";

const studentProfileSchema = new Schema(
  {
    studentId: {
      type: String,
      trim: true,
      unique: true,
      sparse: true,
    },

    college: { type: String, trim: true },
    department: { type: String, trim: true },
    degree: { type: String, trim: true },

    currentYear: { type: Number, min: 1, max: 4 },
    currentSemester: { type: Number, min: 1, max: 8 },
    graduationYear: { type: Number, min: 2000, max: 2100 },

    skills: [
      {
        _id: false,
        name: { type: String, trim: true },
        level: {
          type: String,
          enum: ["beginner", "intermediate", "advanced", "expert"],
          default: "intermediate",
        },
        verificationStatus: {
          type: String,
          enum: ["self_reported", "project_demonstrated", "faculty_verified"],
          default: "self_reported",
        },
        verifiedBy: { type: Schema.Types.ObjectId, ref: "User" },
        verifiedAt: { type: Date },
      },
    ],

    interests: [String],
    researchInterests: [String],
    preferredDomains: [String],

    // Stage 8 structured capability fields (all optional for backward compatibility)
    certifications: { type: [String], default: [] },
    researchExperience: { type: String, trim: true, maxlength: 1500 },
    preferredRoles: { type: [String], default: [] },
    availabilityStatus: {
      type: String,
      enum: ["available", "limited", "unavailable"],
      default: "available",
    },
    weeklyHoursAvailable: { type: Number, min: 0, max: 60 },
    preferredTeamSize: { type: Number, min: 2, max: 8 },
    openToTeamInvites: { type: Boolean, default: true },

    github: { type: String, trim: true },
    linkedin: { type: String, trim: true },
    portfolio: { type: String, trim: true },
  },
  { timestamps: true }
);

export const StudentProfile = mongoose.model("StudentProfile", studentProfileSchema);