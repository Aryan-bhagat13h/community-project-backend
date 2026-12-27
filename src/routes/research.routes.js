import { Router } from "express";
import {
  createStudy,
  exportDataset,
  generateStudyReport,
  getAICostReport,
  getExperimentManifest,
  importDataset,
  interpretStudyWithAI,
  listDatasets,
  listStudies,
  listStudyRuns,
  runBenchmarkExperiment,
  runStatisticalAnalysis,
  updateStudy,
} from "../controllers/research.controller.js";
import { verifyJwt } from "../middlewares/auth.middlerware.js";
import { authorizeRoles } from "../middlewares/role.middleware.js";

const router = Router();
router.use(verifyJwt, authorizeRoles("faculty", "admin"));

// Research studies
router.post("/studies", createStudy);
router.get("/studies", listStudies);
router.patch("/studies/:studyId", updateStudy);
router.get("/studies/:studyId/runs", listStudyRuns);
router.post("/studies/:studyId/reports", generateStudyReport);
router.post("/studies/:studyId/interpret-ai", interpretStudyWithAI);

// Datasets
router.post("/datasets", importDataset);
router.get("/datasets", listDatasets);
router.get("/datasets/:datasetId/export", exportDataset);

// Benchmarking, reproducibility, stats & AI cost
router.post("/benchmarks/run", runBenchmarkExperiment);
router.get("/runs/:runId/manifest", getExperimentManifest);
router.post("/statistics/analyze", runStatisticalAnalysis);
router.get("/ai-cost", getAICostReport);

export default router;
