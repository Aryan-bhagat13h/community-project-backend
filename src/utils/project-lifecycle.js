import { Project, PROJECT_STATUSES } from "../models/project.models.js";

export const updateProjectLifecycle = async (projectId, status, userId, note) => {
  if (!projectId || !PROJECT_STATUSES.includes(status)) return null;

  const set = { status };
  const update = {
    $set: set,
    $push: {
      lifecycleHistory: {
        status,
        at: new Date(),
        ...(userId ? { by: userId } : {}),
        ...(note ? { note: String(note).trim().slice(0, 500) } : {}),
      },
    },
  };

  if (status === "completed") {
    set.completedAt = new Date();
  }

  return Project.findByIdAndUpdate(projectId, update, { new: true }).select(
    "projectName status completedAt lifecycleHistory"
  );
};
