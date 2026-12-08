import { AuditLog } from "../models/audit-log.models.js";

/**
 * Records an immutable platform audit log entry.
 * Failures are swallowed so audit logging never breaks primary operations.
 */
export const recordAuditLog = async ({
  req,
  actorId,
  action,
  targetModel,
  targetId,
  summary,
  details,
}) => {
  const actor = actorId || req?.user?._id;
  if (!actor || !action || !targetModel || !targetId || !summary) return null;

  try {
    return await AuditLog.create({
      actor,
      action,
      targetModel,
      targetId,
      summary: String(summary).trim().slice(0, 500),
      ...(details !== undefined ? { details } : {}),
      ...(req?.ip ? { ip: req.ip } : {}),
    });
  } catch {
    return null;
  }
};
