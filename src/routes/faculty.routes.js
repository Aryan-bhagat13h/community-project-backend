import { Router } from "express";
import {
  createFacultyProfile,
  updateFacultyProfile,
} from "../controllers/faculty-profile.controller.js";
import {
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
} from "../controllers/faculty.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { restrictedToFaculty } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt, restrictedToFaculty);

// Faculty Profile
router.post("/", createFacultyProfile);
router.patch("/me", updateFacultyProfile);

// Mentorship Requests & Active Mentorship
router.get("/mentorship-requests", getMentorshipRequests);
router.patch("/mentorship-requests/accept", acceptMentorshipRequest);
router.patch("/mentorship-requests/reject", rejectMentorshipRequest);
router.get("/mentorship", getMentoredTeam);
router.delete("/mentorship", endMentorship);

// Proposals Review
router.get("/proposals", getMentoredProposals);
router.get("/proposals/:proposalId", getMentoredProposalDetails);
router.patch("/proposals/:proposalId/review", startProposalReview);
router.patch("/proposals/:proposalId/accept", acceptProposal);
router.patch("/proposals/:proposalId/reject", rejectProposal);
router.post("/proposals/:proposalId/suggestions", suggestChanges);

// Project Progress
router.get("/projects/:projectId/progress", seeProjectProgress);

export default router;
