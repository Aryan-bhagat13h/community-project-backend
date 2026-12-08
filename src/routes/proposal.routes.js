import { Router } from "express";
import {
  createProposal,
  updateProposal,
  deleteProposal,
  getProposal,
  getMyProposals,
  submitProposal,
  resubmitProposal,
  resolveSuggestion,
} from "../controllers/proposal.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";

const router = Router();
router.use(verifyJwt);

router.post("/", createProposal);
router.get("/my", getMyProposals);
router.get("/:proposalId", getProposal);
router.patch("/:proposalId", updateProposal);
router.delete("/:proposalId", deleteProposal);
router.post("/:proposalId/submit", submitProposal);
router.post("/:proposalId/resubmit", resubmitProposal);
router.patch("/:proposalId/suggestions/:suggestionId/resolve", resolveSuggestion);

export default router;
