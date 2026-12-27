import { Router } from "express";
import {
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
  removeTeamMember,
  getMyTeam,
} from "../controllers/team.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";

const router = Router();
router.use(verifyJwt);

router.post("/", createTeam);
router.get("/my", getMyTeam);
router.get("/invitations/my", getMyInvitationsAndRequests);
router.patch("/invitations/:invitationId/accept", acceptTeamInvitation);
router.patch("/invitations/:invitationId/reject", rejectTeamInvitation);
router.post("/:teamId/members", addMembers);
router.post("/:teamId/invitations", addMembers);
router.get("/:teamId/invitations", getTeamInvitations);
router.delete("/:teamId/invitations/:invitationId", cancelTeamInvitation);
router.get("/:teamId/requests", getTeamRequests);
router.patch("/:teamId/requests/:requestId/accept", acceptJoinRequest);
router.post("/:teamId/requests", sendJoinRequest);
router.patch("/:teamId/requests/:requestId/reject", rejectJoinRequest);
router.delete("/:teamId/members/:memberId", removeTeamMember);

export default router;
