import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";

import userRouter from "./routes/user.routes.js";
import profileRouter from "./routes/profile.routes.js";
import studentRouter from "./routes/student.routes.js";
import facultyRouter from "./routes/faculty.routes.js";
import adminRouter from "./routes/admin.routes.js";
import reporterRouter from "./routes/reporter.routes.js";
import problemRouter from "./routes/problem.routes.js";
import teamRouter from "./routes/team.routes.js";
import proposalRouter from "./routes/proposal.routes.js";
import healthcheckRouter from "./routes/healthcheck.route.js";
import testStudentRouter from "./routes/test-student.routes.js";
import testFacultyRouter from "./routes/test-faculty.routes.js";
import testAdminRouter from "./routes/test-admin.routes.js";
import finalReportStudentRouter from "./routes/final-report-student.routes.js";
import finalReportFacultyRouter from "./routes/final-report-faculty.routes.js";
import notificationRouter from "./routes/notification.routes.js";
import prototypeRouter from "./routes/prototype.routes.js";
import prototypeFacultyRouter from "./routes/prototype-faculty.routes.js";
import prototypeAdminRouter from "./routes/prototype-admin.routes.js";
import recommendationRouter from "./routes/recommendation.routes.js";
import knowledgeGraphRouter from "./routes/knowledge-graph.routes.js";
import knowledgeMemoryRouter from "./routes/knowledge-memory.routes.js";
import continuityRouter from "./routes/continuity.routes.js";
import workspaceRouter from "./routes/workspace.routes.js";
import teamFeasibilityRouter from "./routes/team-feasibility.routes.js";
import validationRouter from "./routes/validation.routes.js";
import researchRouter from "./routes/research.routes.js";
const app = express();

app.use(cors({
  origin: process.env.ORIGIN_CORS,
  credentials: true,
}));

app.use(express.json({ limit: "16kb" }));
app.use(express.urlencoded({ extended: true, limit: "16kb" }));
app.use(express.static("public"));
app.use(cookieParser());

// Routes
app.use("/api/v1/users", userRouter);
app.use("/api/v1/profile", profileRouter);
app.use("/api/v1/students", studentRouter);
app.use("/api/v1/recommendations", recommendationRouter);
app.use("/api/v1/knowledge-graph", knowledgeGraphRouter);
app.use("/api/v1/knowledge-memory", knowledgeMemoryRouter);
app.use("/api/v1/continuity", continuityRouter);
app.use("/api/v1/workspaces", workspaceRouter);
app.use("/api/v1/team-feasibility", teamFeasibilityRouter);
app.use("/api/v1/validation", validationRouter);
app.use("/api/v1/research", researchRouter);
app.use("/api/v1/faculty/test-reports", testFacultyRouter);
app.use("/api/v1/faculty/final-reports", finalReportFacultyRouter);
app.use("/api/v1/faculty", prototypeFacultyRouter);
app.use("/api/v1/faculty", facultyRouter);
app.use("/api/v1/admin/test-reports", testAdminRouter);
app.use("/api/v1/admin", prototypeAdminRouter);
app.use("/api/v1/admin", adminRouter);
app.use("/api/v1/reporters", reporterRouter);
app.use("/api/v1/problems", problemRouter);
app.use("/api/v1/teams", teamRouter);
app.use("/api/v1/proposals", proposalRouter);
app.use("/api/v1/test-reports", testStudentRouter);
app.use("/api/v1/final-reports", finalReportStudentRouter);
app.use("/api/v1/notifications", notificationRouter);
app.use("/api/v1/healthcheck", healthcheckRouter);
app.use("/api/v1", prototypeRouter);

app.use((req, _res, next) => {
  next({ statusCode: 404, message: `Route not found: ${req.method} ${req.originalUrl}` });
});

app.use((err, _req, res, _next) => {
  let statusCode = err.statusCode || 500;
  let message = err.message || "Internal Server Error";
  let errors = err.errors || [];

  if (err.name === "ValidationError") {
    statusCode = 400;
    message = "Validation failed";
    errors = Object.values(err.errors).map((e) => e.message);
  } else if (err.name === "CastError") {
    statusCode = 400;
    message = `Invalid ${err.path}`;
    errors = [];
  } else if (err.code === 11000) {
    statusCode = 409;
    message = `${Object.keys(err.keyValue || {})[0] || "Value"} already exists`;
    errors = [];
  } else if (err.name === "MulterError") {
    statusCode = 400;
    message = err.code === "LIMIT_FILE_SIZE" ? "File too large (max 5 MB)" : err.message;
    errors = [];
  }

  if (statusCode === 500 && process.env.NODE_ENV === "production") {
    message = "Internal Server Error";
    errors = [];
  }

  res.status(statusCode).json({ success: false, message, errors });
});

export { app };