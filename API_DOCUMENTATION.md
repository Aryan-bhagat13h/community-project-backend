# SolveSphere Backend — Frontend Integration & API Documentation

Base URL: `http://localhost:<PORT>/api/v1` (default `PORT=8000` or `3000` from `.env`)

---

## 1. Environment Variables (`.env`)

| Variable | Required | Description |
| :--- | :--- | :--- |
| `PORT` | Yes | HTTP server port |
| `ORIGIN_CORS` | Yes | Allowed frontend origin for CORS (e.g. `http://localhost:5173`) |
| `MONGODB_URI` | Yes | MongoDB connection string |
| `MONGODB_USERNAME` | Optional | MongoDB username (if templated into URI) |
| `MONGODB_PASSWORD` | Optional | MongoDB password (if templated into URI) |
| `ACCESS_TOKEN_SECRET` | Yes | JWT signing secret for access tokens |
| `ACCESS_TOKEN_EXPIRY` | Yes | Access token TTL (e.g. `1d`) |
| `REFRESH_TOKEN_SECRET` | Yes | JWT signing secret for refresh tokens |
| `REFRESH_TOKEN_EXPIRY` | Yes | Refresh token TTL (e.g. `10d`) |
| `CLOUDINARY_CLOUD_NAME` | Yes | Cloudinary cloud name for media/document uploads |
| `CLOUDINARY_API_KEY` | Yes | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | Yes | Cloudinary API secret |
| `EMAIL` | Yes | Nodemailer SMTP sender email |
| `PASSWORD` | Yes | Nodemailer SMTP password / app password |
| `SMTP_HOST` | Optional | SMTP host (defaults to `smtp.gmail.com`) |
| `SMTP_PORT` | Optional | SMTP port (defaults to `587`) |
| `NODE_ENV` | Optional | `development` \| `production` (controls secure cookies & 500 error masking) |

---

## 2. Authentication & Request Conventions

### Token Transport
- `POST /api/v1/users/login` sets `httpOnly` cookies: `accessToken` and `refreshToken` (`sameSite: "lax"`, `secure` in production).
- Protected endpoints accept **either**:
  - `Cookie: accessToken=<jwt>` (React `fetch` with `credentials: "include"` or Axios with `withCredentials: true`), **or**
  - `Authorization: Bearer <accessToken>` header.
- When `accessToken` expires (`401`), call `POST /api/v1/users/refresh-token` (cookie or `{ refreshToken }` body) to rotate tokens.
- Deactivated accounts (`isActive: false`) receive `403 Account is deactivated` on login and authenticated requests.

### Standard Response Format
**Success (`2xx`):**
```json
{
  "statusCode": 200,
  "data": { ... },
  "message": "Human-readable message",
  "success": true
}
```

**Error (`4xx` / `5xx`):**
```json
{
  "success": false,
  "message": "Error summary",
  "errors": []
}
```

### File Upload Examples (`multipart/form-data`)
Do **not** manually set `Content-Type: multipart/form-data` in `fetch`/Axios; pass a `FormData` instance so the browser sets the boundary.

- **Single/Dual Media Upload** (`POST /api/v1/profile`, `PATCH /api/v1/profile/me/photo`, `POST /api/v1/problems` — max 5 MB per file, `image/jpeg|png|webp|gif` or `video/mp4|webm|quicktime`):
```js
const formData = new FormData();
formData.append("phone", "+919876543210");
formData.append("bio", "Community engineer");
formData.append("profilePhoto", fileInput.files[0]);

await fetch(`${BASE_URL}/profile`, {
  method: "POST",
  credentials: "include",
  body: formData,
});
```

- **Multi-file Attachment Upload** (`POST /api/v1/prototypes/:prototypeId/attachments`, `POST /api/v1/test-reports/:testReportId/evidence`, `POST /api/v1/final-reports/:finalReportId/documents` — field name `files`, max 5 files, max 50 MB each, images/videos/PDF/DOC/PPT/TXT):
```js
const formData = new FormData();
formData.append("category", "final_report_pdf"); // required for final-reports documents
for (const file of fileInput.files) {
  formData.append("files", file);
}
await fetch(`${BASE_URL}/final-reports/${finalReportId}/documents`, {
  method: "POST",
  credentials: "include",
  body: formData,
});
```

---

## 3. API Endpoints Reference

### 3.1 Health Check
| Method | Endpoint | Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/healthcheck` | Public | Returns `200 { success: true, message: "healthy" }` |

### 3.2 Authentication & Users (`/users`)
| Method | Endpoint | Role | Request Body | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/users/register` | Public | `{ fullname, username, email, password }` (password min 8 chars; role defaults to `student`) | `201` created user | `400`, `409` |
| `POST` | `/users/login` | Public | `{ email? \| username?, password }` | `200` `{ user }` + cookies | `400`, `401`, `403` |
| `POST` | `/users/refresh-token` | Cookie/Token | `{ refreshToken? }` (or cookie) | `200` rotated cookies | `401` |
| `POST` | `/users/logout` | Any Auth | — | `200` clears cookies | `401` |

### 3.3 Base & Role Profiles
| Method | Endpoint | Role | Request Body / Form | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/profile` | Any Auth | `FormData`: `phone`, `bio?`, `name?`, `profilePhoto` (file) | `201` base profile | `400`, `409` |
| `GET` | `/profile/me` | Any Auth | — | `200` profile + `user` + `roleProfile` | `404` |
| `PATCH` | `/profile/me` | Any Auth | `{ phone?, bio? }` | `200` updated profile | `400`, `404` |
| `PATCH` | `/profile/me/photo` | Any Auth | `FormData`: `profilePhoto` (file) | `200` updated profile | `400`, `404` |
| `POST` | `/students` | `student` | `{ studentId?, collegeName, department?, course?, yearOfStudy?, skills?, interests? }` | `201` student profile | `400`, `404`, `409` |
| `PATCH` | `/students/me` | `student` | Any updatable student profile fields | `200` student profile | `400`, `404` |
| `POST` | `/faculty` | `faculty` | `{ facultyId?, institution, department?, designation?, expertise?, mentorshipAreas?, ... }` | `201` faculty profile | `400`, `404`, `409` |
| `PATCH` | `/faculty/me` | `faculty` | Any updatable faculty profile fields | `200` faculty profile | `400`, `404` |
| `POST` | `/reporters` | `reporter` | `{ reporterType, organizationName?, contactPerson?, ... }` | `201` reporter profile | `400`, `404`, `409` |
| `PATCH` | `/reporters/me` | `reporter` | Any updatable reporter profile fields | `200` reporter profile | `400`, `404` |

### 3.4 Problems (`/problems`)
| Method | Endpoint | Role | Request Body / Form | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/problems` | Any Auth | `FormData`: `title`, `description`, `category`, `problemType`, `preferredCommunication`, `coordinates` (`[lng, lat]`), `locationType`, `isPopulationAffected`, `approxNoPeopleAffected`, `hasAffectedGroups`, `problemPhoto` (file), `problemVideo?` (file) | `201` problem | `400` |
| `GET` | `/problems/:problemId` | Any Auth | — | `200` problem tracking details | `400`, `404` |
| `PATCH` | `/problems/:problemId` | Owner | Updatable problem fields (only when `pending` or `needs_revision`) | `200` updated problem | `400`, `404`, `409` |
| `DELETE` | `/problems/:problemId` | Owner | `{ deleteReason }` | `200` soft-deleted problem | `400`, `404` |

### 3.5 Student Workflows, Projects & Mentorship (`/students`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/students/problems` | `student` | Query: `page, limit, severity, urgency, locationType, skills, search, sortBy, order` | `200` `{ problems, pagination }` | `400` |
| `GET` | `/students/problems/saved` | `student` | — | `200` saved problems | `401` |
| `POST` | `/students/problems/:problemId/save` | `student` | — | `201`/`200` saved entry | `400`, `404` |
| `DELETE` | `/students/problems/:problemId/save` | `student` | — | `200` unsaved | `400`, `404` |
| `POST` | `/students/problems/:problemId/adopt` | `student` | — | `200` adopted problem | `400`, `404`, `409` |
| `POST` | `/students/problems/:problemId/abandon` | `student` | — | `200` abandoned | `400`, `404` |
| `DELETE` | `/students/problems/:problemId/adopt` | `student` | — | `200` abandoned | `400`, `404` |
| `POST` | `/students/projects` | `student` | `{ projectName, projectDescription?, objective, expectedSolution, technologies[], estimatedDuration?, problemId, teamId }` | `201` project | `400`, `404`, `409` |
| `GET` | `/students/projects` | `student` | — | `200` user's projects | `401` |
| `GET` | `/students/projects/:projectId` | `student` | — | `200` project details | `400`, `404` |
| `PATCH` | `/students/projects/:projectId` | `student` (member) | `{ projectName?, projectDescription?, objective?, expectedSolution?, technologies?, estimatedDuration? }` | `200` updated project | `400`, `404` |
| `DELETE` | `/students/projects/:projectId` | `student` (leader) | — | `200` deleted | `400`, `404` |
| `POST` | `/students/projects/:projectId/progress` | `student` (member) | `{ title, description, percentComplete?, completedMilestones?, challenges?, nextSteps?, attachments? }` | `201` progress update (notifies mentor) | `400`, `404` |
| `GET` | `/students/mentors/:facultyId` | `student` | — | `200` faculty profile + `isAvailableForMentoring` | `400`, `404` |
| `GET` | `/students/teams/:teamId/mentors` | `student` | Query: `projectId?, limit?` | `200` `{ keywords, mentors }` | `400`, `404`, `409` |
| `GET` | `/students/teams/:teamId/mentor` | `student` (member) | — | `200` `{ status, mentor }` | `400`, `404` |
| `DELETE` | `/students/teams/:teamId/mentor` | `student` (leader) | — | `200` mentor removed (notifies faculty) | `400`, `404` |
| `POST` | `/students/teams/:teamId/mentors/:facultyId/request` | `student` (leader) | — | `201` request sent (notifies + emails faculty) | `400`, `404`, `409` |
| `DELETE` | `/students/teams/:teamId/mentors/:facultyId/request` | `student` (leader) | — | `200` request cancelled (notifies + emails faculty) | `400`, `404` |

### 3.6 Teams (`/teams`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/teams` | Any Auth | `{ name, description?, maxMembers? }` | `201` team | `400`, `409` |
| `GET` | `/teams/my` | Any Auth | — | `200` user's teams | `401` |
| `POST` | `/teams/:teamId/members` | Leader | `{ userIds: [] }` | `200` updated team | `400`, `404`, `409` |
| `DELETE` | `/teams/:teamId/members/:memberId` | Leader/Self | — | `200` updated team | `400`, `404` |
| `POST` | `/teams/:teamId/requests` | Non-member | `{ message? }` | `201` join request (notifies leader) | `400`, `404`, `409` |
| `GET` | `/teams/:teamId/requests` | Leader | — | `200` pending join requests | `400`, `404` |
| `PATCH` | `/teams/:teamId/requests/:requestId/accept` | Leader | — | `200` updated team (notifies + emails requester) | `400`, `404`, `409` |
| `PATCH` | `/teams/:teamId/requests/:requestId/reject` | Leader | — | `200` rejected request (notifies + emails requester) | `400`, `404` |

### 3.7 Proposals (`/proposals`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/proposals` | Team member | `{ projectId, title, peopleAffected, solutionDescription, howItWorks, description?, problemSummary?, rootCauses?, keyFeatures?, resources?, budget?, timeline?, beneficiaries?, riskAssessment?, attachments? }` | `201` draft proposal | `400`, `404`, `409` |
| `GET` | `/proposals/my` | Team member | — | `200` team proposals | `401` |
| `GET` | `/proposals/:proposalId` | Member/Mentor/Admin | — | `200` populated proposal | `400`, `403`, `404` |
| `PATCH` | `/proposals/:proposalId` | Team member | Partial proposal fields (when `draft` or `needs_revision`) | `200` updated proposal | `400`, `404`, `409` |
| `DELETE` | `/proposals/:proposalId` | Team leader | — (only `draft`) | `200` `{ proposalId }` | `400`, `404` |
| `POST` | `/proposals/:proposalId/submit` | Team member | — | `200` submitted (project -> `proposal_submitted`, notifies mentor) | `400`, `404`, `409` |
| `POST` | `/proposals/:proposalId/resubmit` | Team member | `{ note? }` | `200` resubmitted (notifies mentor) | `400`, `404`, `409` |
| `PATCH` | `/proposals/:proposalId/suggestions/:suggestionId/resolve` | Team member | — | `200` suggestion resolved | `400`, `404` |

### 3.8 Prototypes (Mounted under `/api/v1`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/projects/:projectId/prototypes` | `student` | `{ title, description, type, technologies?, completedFeatures?, demoUrl?, repositoryUrl?, ... }` | `201` prototype draft | `400`, `403`, `404`, `409` |
| `GET` | `/projects/:projectId/prototypes` | Member/Mentor/Admin | — | `200` project prototypes | `400`, `403`, `404` |
| `GET` | `/prototypes/my` | `student` | — | `200` team prototypes | `401` |
| `GET` | `/prototypes/:prototypeId` | Member/Mentor/Admin | — | `200` prototype | `400`, `403`, `404` |
| `PATCH` | `/prototypes/:prototypeId` | `student` | Updatable prototype fields | `200` updated prototype | `400`, `403`, `404`, `409` |
| `DELETE` | `/prototypes/:prototypeId` | `student` | — | `200` soft deleted | `400`, `403`, `404` |
| `POST` | `/prototypes/:prototypeId/attachments` | `student` | `FormData`: `files` (max 5) | `200` updated attachments | `400`, `403`, `404` |
| `DELETE` | `/prototypes/:prototypeId/attachments/:attachmentId` | `student` | — | `200` updated prototype | `400`, `403`, `404` |
| `POST` | `/prototypes/:prototypeId/submit` | `student` (leader) | — | `200` submitted (project -> `prototype_submitted`, notifies mentor) | `400`, `404`, `409` |
| `POST` | `/prototypes/:prototypeId/resubmit` | `student` (leader) | `{ note? }` | `200` resubmitted (notifies reviewer) | `400`, `404`, `409` |
| `GET` | `/prototypes/:prototypeId/status` | Member/Mentor/Admin | — | `200` status | `400`, `403`, `404` |
| `GET` | `/prototypes/:prototypeId/feedback` | Member/Mentor/Admin | — | `200` feedback | `400`, `403`, `404` |
| `GET` | `/prototypes/:prototypeId/history` | Member/Mentor/Admin | — | `200` version history | `400`, `403`, `404` |

### 3.9 Test Reports (`/test-reports`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/test-reports/prototypes/:prototypeId` | `student` | `{ title, description, testingMethod, testingSummary, totalTests?, passedTests?, failedTests?, blockedTests?, bugsFound?, environment?, ... }` | `201` draft test report | `400`, `403`, `404`, `409` |
| `GET` | `/test-reports/projects/:projectId` | `student` | — | `200` project test reports | `400`, `403`, `404` |
| `GET` | `/test-reports/my` | `student` | — | `200` team test reports | `401` |
| `GET` | `/test-reports/:testReportId` | `student` | — | `200` test report | `400`, `403`, `404` |
| `PATCH` | `/test-reports/:testReportId` | `student` | Partial fields | `200` updated test report | `400`, `403`, `404`, `409` |
| `DELETE` | `/test-reports/:testReportId` | `student` | — | `200` soft deleted | `400`, `403`, `404` |
| `POST` | `/test-reports/:testReportId/evidence` | `student` | `FormData`: `files` (max 5) | `201` evidence list | `400`, `403`, `404` |
| `DELETE` | `/test-reports/:testReportId/evidence/:evidenceId` | `student` | — | `200` evidence list | `400`, `403`, `404` |
| `POST` | `/test-reports/:testReportId/submit` | `student` | — | `200` submitted (project -> `testing`, notifies mentor) | `400`, `403`, `404`, `409` |
| `POST` | `/test-reports/:testReportId/resubmit` | `student` | `{ note? }` | `200` resubmitted (notifies mentor) | `400`, `403`, `404`, `409` |
| `GET` | `/test-reports/:testReportId/feedback` | `student` | — | `200` feedback | `400`, `403`, `404` |
| `GET` | `/test-reports/:testReportId/history` | `student` | — | `200` status & review history | `400`, `403`, `404` |

### 3.10 Final Reports & Impact Assessment (`/final-reports`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/final-reports/projects/:projectId` | `student` | `{ title, executiveSummary, problemStatement, solutionOverview, methodology, implementationDetails, outcomesAndResults, impactAssessment?: { peopleBenefited, communitiesImpacted, impactSummary, sustainabilityPlan, metrics }, ... }` | `201` draft final report | `400`, `403`, `404`, `409` |
| `GET` | `/final-reports/my` | `student` | — | `200` team final reports | `401` |
| `GET` | `/final-reports/:finalReportId` | `student` | — | `200` final report | `400`, `403`, `404` |
| `PATCH` | `/final-reports/:finalReportId` | `student` | Partial fields | `200` updated final report | `400`, `403`, `404`, `409` |
| `DELETE` | `/final-reports/:finalReportId` | `student` | — | `200` soft deleted | `400`, `403`, `404` |
| `POST` | `/final-reports/:finalReportId/documents` | `student` | `FormData`: `category` (`final_report_pdf \| presentation \| source_code_archive \| user_manual \| certificate \| supporting_document`), `files` | `200` documents | `400`, `403`, `404` |
| `DELETE` | `/final-reports/:finalReportId/documents/:documentId` | `student` | — | `200` documents | `400`, `403`, `404` |
| `POST` | `/final-reports/:finalReportId/submit` | `student` | — | `200` submitted (project -> `final_report_submitted`, notifies mentor) | `400`, `403`, `404`, `409` |
| `POST` | `/final-reports/:finalReportId/resubmit` | `student` | `{ note? }` | `200` resubmitted (notifies mentor) | `400`, `403`, `404`, `409` |
| `GET` | `/final-reports/:finalReportId/evaluation` | `student` | — | `200` evaluation & score | `400`, `403`, `404` |

### 3.11 Faculty Workflows (`/faculty`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/faculty/mentorship-requests` | `faculty` | — | `200` `{ requests }` | `403`, `404` |
| `PATCH` | `/faculty/mentorship-requests/accept` | `faculty` | — | `200` accepted (notifies + emails team) | `403`, `404` |
| `PATCH` | `/faculty/mentorship-requests/reject` | `faculty` | — | `200` rejected (notifies + emails team) | `403`, `404` |
| `GET` | `/faculty/mentorship` | `faculty` | — | `200` `{ team, projects, mentoredSince }` | `403` |
| `DELETE` | `/faculty/mentorship` | `faculty` | — | `200` mentorship ended (notifies + emails team) | `403`, `404` |
| `GET` | `/faculty/proposals` | `faculty` | Query: `status?` | `200` mentored proposals | `400`, `403` |
| `GET` | `/faculty/proposals/:proposalId` | `faculty` | — | `200` proposal details | `400`, `403`, `404` |
| `PATCH` | `/faculty/proposals/:proposalId/review` | `faculty` | — | `200` `under_review` | `400`, `403`, `404` |
| `PATCH` | `/faculty/proposals/:proposalId/accept` | `faculty` | — | `200` approved (project -> `proposal_approved`, notifies team) | `400`, `403`, `404` |
| `PATCH` | `/faculty/proposals/:proposalId/reject` | `faculty` | `{ rejectionReason }` | `200` rejected (project -> `on_hold`, notifies team) | `400`, `403`, `404` |
| `POST` | `/faculty/proposals/:proposalId/suggestions` | `faculty` | `{ suggestions: [{ section?, message }] }` | `200` `needs_revision` (notifies team) | `400`, `403`, `404` |
| `GET` | `/faculty/projects/:projectId/progress` | `faculty` | Query: `page?, limit?` | `200` `{ project, latestPercentComplete, updates, pagination }` | `400`, `403`, `404` |
| `GET` | `/faculty/prototypes/assigned` | `faculty` | Query: `status?, page?, limit?` | `200` assigned prototypes | `403` |
| `GET` | `/faculty/prototypes/queue` | `faculty` | — | `200` pending review queue | `403` |
| `GET` | `/faculty/prototypes/:prototypeId` | `faculty` | — | `200` prototype + currentReview | `400`, `404` |
| `PUT` | `/faculty/prototypes/:prototypeId/review` | `faculty` | `{ scores?, strengths?, weaknesses?, summary? }` | `200` saved review | `400`, `404`, `409` |
| `POST` | `/faculty/prototypes/:prototypeId/comments` | `faculty` | `{ text, section?, visibleToTeam? }` | `200` review comments | `400`, `404`, `409` |
| `POST` | `/faculty/prototypes/:prototypeId/approve` | `faculty` | `{ feedback? }` | `200` approved (project -> `prototype_approved`, notifies team) | `400`, `404`, `409` |
| `POST` | `/faculty/prototypes/:prototypeId/request-changes` | `faculty` | `{ feedback (min 10), requestedChanges? }` | `200` `changes_requested` (notifies team) | `400`, `404`, `409` |
| `POST` | `/faculty/prototypes/:prototypeId/reject` | `faculty` | `{ reason \| feedback (min 10) }` | `200` rejected (notifies team) | `400`, `404`, `409` |
| `GET` | `/faculty/prototypes/:prototypeId/reviews` | `faculty` | — | `200` review history | `400`, `404` |
| `GET` | `/faculty/prototypes/:prototypeId/compare` | `faculty` | Query: `from?, to?` | `200` version comparison | `400`, `404` |
| `GET` | `/faculty/test-reports` | `faculty` | Query: `status?` | `200` assigned test reports | `400` |
| `GET` | `/faculty/test-reports/:testReportId` | `faculty` | — | `200` `{ report, reviews }` | `400`, `404` |
| `PATCH` | `/faculty/test-reports/:testReportId/review` | `faculty` | — | `200` `under_review` | `400`, `404`, `409` |
| `POST` | `/faculty/test-reports/:testReportId/approve` | `faculty` | `{ testingMethodScore?, testCoverageScore?, resultAccuracyScore?, evidenceScore?, feedback?, suggestions? }` | `200` approved (project -> `testing_approved`, notifies team) | `400`, `404`, `409` |
| `POST` | `/faculty/test-reports/:testReportId/request-changes` | `faculty` | `{ feedback?, requiredChanges?, ... }` | `200` `changes_requested` (notifies team) | `400`, `404`, `409` |
| `POST` | `/faculty/test-reports/:testReportId/reject` | `faculty` | `{ feedback?, ... }` | `200` rejected (notifies team) | `400`, `404`, `409` |
| `GET` | `/faculty/test-reports/:testReportId/history` | `faculty` | — | `200` review history | `400`, `404` |
| `GET` | `/faculty/final-reports` | `faculty` | Query: `status?` | `200` assigned final reports | `400` |
| `GET` | `/faculty/final-reports/:finalReportId` | `faculty` | — | `200` `{ report, evaluations }` | `400`, `404` |
| `PATCH` | `/faculty/final-reports/:finalReportId/review` | `faculty` | — | `200` `under_review` | `400`, `404`, `409` |
| `POST` | `/faculty/final-reports/:finalReportId/approve` | `faculty` | `{ completenessScore, technicalDepthScore, impactScore, documentationScore, presentationScore, grade, feedback?, suggestions? }` | `200` approved (project -> `completed`, notifies team) | `400`, `404`, `409` |
| `POST` | `/faculty/final-reports/:finalReportId/request-changes` | `faculty` | `{ ...requiredChanges?, feedback? }` | `200` `changes_requested` (notifies team) | `400`, `404`, `409` |
| `POST` | `/faculty/final-reports/:finalReportId/reject` | `faculty` | `{ ...feedback? }` | `200` rejected (project -> `on_hold`, notifies team) | `400`, `404`, `409` |

### 3.12 Notifications (`/notifications`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `GET` | `/notifications` | Any Auth | Query: `page?, limit?, unreadOnly?, type?` | `200` `{ notifications, unreadCount, pagination }` | `400`, `401` |
| `GET` | `/notifications/unread-count` | Any Auth | — | `200` `{ unreadCount }` | `401` |
| `PATCH` | `/notifications/read-all` | Any Auth | — | `200` `{ modifiedCount }` | `401` |
| `PATCH` | `/notifications/:notificationId/read` | Owner | — | `200` notification | `400`, `404` |
| `DELETE` | `/notifications/:notificationId` | Owner | — | `200` `{ notificationId }` | `400`, `404` |

### 3.13 Admin Operations, Analytics & Audit Logs (`/admin`)
| Method | Endpoint | Role | Request | Success Response | Errors |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `POST` | `/admin` | `super_admin` | `{ userId, adminType?, department?, responsibilities? }` | `201` admin profile | `400`, `403`, `404`, `409` |
| `PATCH` | `/admin/me` | `admin` | `{ department?, responsibilities? }` | `200` admin profile | `400`, `404` |
| `PATCH` | `/admin/:userId/type` | `super_admin` | `{ adminType }` | `200` admin profile | `400`, `403`, `404` |
| `GET` | `/admin/problems` | `admin` | Query: `page, limit, status, verificationStatus, isRejected, search, sortBy, order, includeDeleted` | `200` `{ problems, pagination }` | `400` |
| `PATCH` | `/admin/problems/:problemId/status` | `admin` | `{ verificationStatus }` | `200` problem (notifies reporter, logs audit) | `400`, `404` |
| `PATCH` | `/admin/problems/:problemId/reject` | `admin` | `{ rejectionReason }` | `200` problem (notifies reporter, logs audit) | `400`, `404` |
| `PATCH` | `/admin/problems/:problemId/severity-urgency` | `admin` | `{ severity, urgency }` | `200` problem (logs audit) | `400`, `404` |
| `GET` | `/admin/users` | `admin` | Query: `page, limit, role, isActive, search` | `200` `{ users, pagination }` | `400` |
| `GET` | `/admin/users/:userId` | `admin` | — | `200` `{ user, profile }` | `400`, `404` |
| `PATCH` | `/admin/users/:userId/status` | `admin` | `{ isActive, reason? }` | `200` user (logs audit) | `400`, `404` |
| `GET` | `/admin/verifications/faculty` | `admin` | Query: `verificationStatus?, page?, limit?` | `200` `{ profiles, pagination }` | `400` |
| `PATCH` | `/admin/verifications/faculty/:facultyId` | `admin` | `{ verificationStatus, note? }` | `200` faculty profile (notifies + logs audit) | `400`, `404` |
| `GET` | `/admin/verifications/reporters` | `admin` | Query: `verificationStatus?, page?, limit?` | `200` `{ profiles, pagination }` | `400` |
| `PATCH` | `/admin/verifications/reporters/:reporterId` | `admin` | `{ verificationStatus, note? }` | `200` reporter profile (notifies + logs audit) | `400`, `404` |
| `GET` | `/admin/projects` | `admin` | Query: `status?, search?, page?, limit?` | `200` `{ projects, pagination }` | `400` |
| `PATCH` | `/admin/projects/:projectId/status` | `admin` | `{ status, note? }` | `200` project (notifies team + mentor, logs audit) | `400`, `404` |
| `GET` | `/admin/proposals` | `admin` | Query: `status?, page?, limit?` | `200` `{ proposals, pagination }` | `400` |
| `GET` | `/admin/dashboard/stats` | `admin` | — | `200` full platform stats | `403` |
| `GET` | `/admin/dashboard/analytics` | `admin` | Query: `days?` (1–365) | `200` daily trends | `403` |
| `GET` | `/admin/audit-logs` | `admin` | Query: `actor?, action?, targetModel?, targetId?, from?, to?, page?, limit?` | `200` `{ logs, pagination }` | `400` |
| `GET` | `/admin/activity` | `admin` | Query: `limit?` | `200` `{ activities }` | `403` |
| `GET` | `/admin/test-reports` | `admin` | Query: `status?, prototype?, project?, team?, reviewer?, unassigned?, from?, to?, page?, limit?` | `200` test reports | `400` |
| `GET` | `/admin/test-reports/statistics` | `admin` | Query: `months?` | `200` test report analytics | `403` |
| `GET` | `/admin/test-reports/:testReportId` | `admin` | — | `200` `{ report, reviews }` | `400`, `404` |
| `POST` | `/admin/test-reports/:testReportId/assign-reviewer` | `admin` | `{ reviewerId }` | `200` assigned (logs audit) | `400`, `404`, `409` |
| `POST` | `/admin/test-reports/:testReportId/reassign-reviewer` | `admin` | `{ reviewerId, reason }` | `200` reassigned (logs audit) | `400`, `404`, `409` |
| `GET` | `/admin/prototypes` | `admin` | Query: `page?, limit?` | `200` prototypes | `403` |
| `GET` | `/admin/prototypes/search` | `admin` | Query: `q?, page?, limit?` | `200` search results | `403` |
| `GET` | `/admin/prototypes/filter` | `admin` | Query: `status?, type?, flagged?, ...` | `200` filtered prototypes | `403` |
| `GET` | `/admin/prototypes/pending` | `admin` | — | `200` pending prototypes | `403` |
| `GET` | `/admin/prototypes/statistics` | `admin` | — | `200` prototype stats | `403` |
| `GET` | `/admin/audit` | `admin` | — | `200` prototype audit logs | `403` |
| `GET` | `/admin/prototypes/:prototypeId` | `admin` | — | `200` prototype details | `400`, `404` |
| `GET` | `/admin/prototypes/:prototypeId/audit` | `admin` | — | `200` prototype audit logs | `400`, `404` |
| `POST` | `/admin/prototypes/:prototypeId/assign-reviewer` | `admin` | `{ reviewerId }` | `200` assigned | `400`, `404` |
| `POST` | `/admin/prototypes/:prototypeId/reassign-reviewer` | `admin` | `{ reviewerId, reason }` | `200` reassigned | `400`, `404` |
| `POST` | `/admin/prototypes/:prototypeId/flag` | `admin` | `{ reason }` | `200` flagged | `400`, `404` |
| `POST` | `/admin/prototypes/:prototypeId/unflag` | `admin` | — | `200` unflagged | `400`, `404` |
| `POST` | `/admin/prototypes/:prototypeId/remove` | `admin` | `{ reason }` | `200` removed | `400`, `404` |
| `POST` | `/admin/prototypes/:prototypeId/restore` | `admin` | — | `200` restored | `400`, `404` |
