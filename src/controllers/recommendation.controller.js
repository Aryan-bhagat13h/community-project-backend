import mongoose from "mongoose";
import { RECOMMENDATION_FEEDBACK_TYPES } from "../models/recommendation-feedback.models.js";
import { ApiError } from "../utils/api-error.js";
import { ApiResponse } from "../utils/api-response.js";
import { asyncHandler } from "../utils/async-handler.js";
import {
  getRecommendationExplanationForProblem,
  getRecommendationsForStudent,
  getSkillGapsForProblem,
  recordRecommendationFeedback,
} from "../utils/recommendation.service.js";

export const getRecommendedProblems = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const limit = req.query.limit !== undefined ? Number(req.query.limit) : 6;
  if (!Number.isInteger(limit) || limit < 1 || limit > 15) {
    throw new ApiError(400, "limit must be an integer between 1 and 15");
  }

  const page = req.query.page !== undefined ? Number(req.query.page) : 1;
  if (!Number.isInteger(page) || page < 1) {
    throw new ApiError(400, "page must be a positive integer");
  }

  const category = req.query.category ? String(req.query.category).trim() : "";
  const difficulty = req.query.difficulty ? String(req.query.difficulty).trim() : "";
  const sortBy = req.query.sortBy === "newest" ? "newest" : "matchScore";
  const forceRefresh = String(req.query.refresh).toLowerCase() === "true";

  const result = await getRecommendationsForStudent(req.user._id, {
    limit,
    page,
    category,
    difficulty,
    sortBy,
    forceRefresh,
    includeGeneral: true,
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        recommendationType: result.recommendationType,
        recommendations: result.recommendations,
        pagination: result.pagination,
        meta: result.meta,
      },
      result.message
    )
  );
});

export const getProblemRecommendationExplanation = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }
  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const explanation = await getRecommendationExplanationForProblem(req.user._id, problemId);
  if (!explanation) {
    throw new ApiError(404, "Problem not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, explanation, "Recommendation explanation fetched successfully"));
});

export const postRecommendationFeedback = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const { problemId, feedback } = req.body ?? {};
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Valid problemId is required");
  }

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

export const getProblemSkillGaps = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }
  const { problemId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(problemId)) {
    throw new ApiError(400, "Invalid problem id");
  }

  const gaps = await getSkillGapsForProblem(req.user._id, problemId);
  if (!gaps) {
    throw new ApiError(404, "Problem not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, gaps, "Skill gap analysis fetched successfully"));
});

export const refreshRecommendations = asyncHandler(async (req, res) => {
  if (!req.user?._id) {
    throw new ApiError(401, "Unauthorised access");
  }

  const limit = req.body?.limit !== undefined ? Number(req.body.limit) : 6;
  const safeLimit = Number.isInteger(limit) && limit >= 1 && limit <= 15 ? limit : 6;

  const result = await getRecommendationsForStudent(req.user._id, {
    limit: safeLimit,
    forceRefresh: true,
    includeGeneral: true,
  });

  return res.status(200).json(
    new ApiResponse(
      200,
      {
        recommendationType: result.recommendationType,
        recommendations: result.recommendations,
        pagination: result.pagination,
        meta: result.meta,
      },
      result.message
    )
  );
});
