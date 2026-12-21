import { Server } from "socket.io";
import jwt from "jsonwebtoken";
import { User } from "./models.js";

let socketServer;

export function attachRealtime(server) {
  socketServer = new Server(server, {
    cors: { origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" },
  });

  socketServer.use(async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== "string") return next(new Error("Authentication required."));
    let payload;
    try {
      payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
      return next(new Error("Authentication required."));
    }
    let user;
    try {
      user = await User.findById(payload.sub).select("status");
      if (!user || user.status !== "active") return next(new Error("Authentication required."));
      socket.data.userId = String(user._id);
      socket.data.tokenExpiresAt = payload.exp ? payload.exp * 1000 : null;
      next();
    } catch (error) {
      next(error);
    }
  });

  socketServer.on("connection", (socket) => {
    socket.join(`user:${socket.data.userId}`);
    const expiresAt = socket.data.tokenExpiresAt;
    if (expiresAt) {
      const disconnectTimer = setTimeout(() => socket.disconnect(true), Math.max(0, expiresAt - Date.now()));
      disconnectTimer.unref?.();
      socket.on("disconnect", () => clearTimeout(disconnectTimer));
    }
  });
}

export function emitToUser(userId, event, payload) {
  if (!socketServer) throw new Error("Socket.IO has not been attached to the HTTP server.");
  socketServer.to(`user:${userId}`).emit(event, payload);
}

export function disconnectUser(userId) {
  if (!socketServer) throw new Error("Socket.IO has not been attached to the HTTP server.");
  socketServer.in(`user:${userId}`).disconnectSockets(true);
}
