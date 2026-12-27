import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { User } from "../models/user.models.js";
import { MESSAGE_RATE_LIMIT } from "../config/workspace.config.js";
import { resolveWorkspaceAccess } from "./workspace.service.js";

let ioInstance = null;
const userMessageWindows = new Map();

function parseCookieHeader(cookieHeader = "") {
  const out = {};
  for (const part of String(cookieHeader).split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) out[key] = decodeURIComponent(val);
  }
  return out;
}

export function checkMessageRateLimit(userId) {
  const key = String(userId);
  const now = Date.now();
  const windowMs = 60 * 1000;
  const timestamps = (userMessageWindows.get(key) || []).filter((t) => now - t < windowMs);
  if (timestamps.length >= MESSAGE_RATE_LIMIT.maxPerMinute) {
    return false;
  }
  timestamps.push(now);
  userMessageWindows.set(key, timestamps);
  return true;
}

export function initSocketServer(httpServer) {
  const io = new Server(httpServer, {
    cors: {
      origin: process.env.ORIGIN_CORS || "http://localhost:5173",
      credentials: true,
    },
  });

  // JWT-based socket authentication
  io.use(async (socket, next) => {
    try {
      const cookies = parseCookieHeader(socket.handshake.headers?.cookie);
      const authHeader = socket.handshake.headers?.authorization || "";
      const token =
        socket.handshake.auth?.token ||
        cookies.accessToken ||
        (authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null);

      if (!token) {
        return next(new Error("Authentication required"));
      }
      const decoded = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
      const user = await User.findById(decoded?._id).select("_id username fullname role isActive").lean();
      if (!user || user.isActive === false) {
        return next(new Error("Unauthorized user"));
      }
      socket.user = user;
      return next();
    } catch {
      return next(new Error("Invalid authentication token"));
    }
  });

  io.on("connection", (socket) => {
    socket.on("workspace:join", async ({ workspaceId } = {}, ack) => {
      try {
        const access = await resolveWorkspaceAccess(socket.user, workspaceId);
        const room = `workspace:${String(access.workspace._id)}`;
        await socket.join(room);
        socket.data.joinedWorkspaces = socket.data.joinedWorkspaces || new Set();
        socket.data.joinedWorkspaces.add(String(access.workspace._id));
        if (typeof ack === "function") {
          ack({ ok: true, workspaceId: String(access.workspace._id), role: access.workspaceRole });
        }
      } catch (err) {
        if (typeof ack === "function") {
          ack({ ok: false, message: err?.message || "Access denied" });
        }
      }
    });

    socket.on("workspace:leave", ({ workspaceId } = {}) => {
      if (!workspaceId) return;
      const room = `workspace:${String(workspaceId)}`;
      socket.leave(room);
      socket.data.joinedWorkspaces?.delete(String(workspaceId));
    });

    socket.on("workspace:typing", ({ workspaceId, isTyping } = {}) => {
      if (!workspaceId || !socket.data.joinedWorkspaces?.has(String(workspaceId))) return;
      socket.to(`workspace:${String(workspaceId)}`).emit("workspace:typing", {
        workspaceId: String(workspaceId),
        userId: String(socket.user._id),
        fullname: socket.user.fullname || socket.user.username,
        isTyping: Boolean(isTyping),
      });
    });
  });

  ioInstance = io;
  return io;
}

export function emitToWorkspace(workspaceId, event, payload) {
  if (!ioInstance || !workspaceId) return;
  ioInstance.to(`workspace:${String(workspaceId)}`).emit(event, payload);
}

export function getSocketServer() {
  return ioInstance;
}
