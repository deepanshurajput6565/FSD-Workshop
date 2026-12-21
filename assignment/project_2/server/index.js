import "dotenv/config";
import express from "express";
import cors from "cors";
import { createServer } from "node:http";
import mongoose from "mongoose";
import authRoutes from "./routes/auth.js";
import hrRoutes from "./routes/hr.js";
import { authenticate } from "./middleware.js";
import { migrateLegacyEmployeeProfiles } from "./models.js";
import { attachRealtime } from "./realtime.js";

const app = express();
const httpServer = createServer(app);
const port = Number(process.env.PORT) || 5000;

app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
app.use(express.json({ limit: "20kb" }));
app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.use("/api/auth", authRoutes);
app.use("/api/hr", authenticate, hrRoutes);
app.use("/api", authenticate, hrRoutes);
app.use((error, _req, res, _next) => {
  if (error.code === 11000) return res.status(409).json({ message: "That email, employee ID, department, payroll period, or performance review period is already in use." });
  if (error.name === "ValidationError" || error.name === "CastError") return res.status(400).json({ message: error.message });
  console.error(error);
  res.status(500).json({ message: "An unexpected server error occurred." });
});

if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET is missing. Copy .env.example to .env and set a long random value.");
if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is missing. Set it in .env to your MongoDB Atlas connection string.");

await mongoose.connect(process.env.MONGODB_URI);
await migrateLegacyEmployeeProfiles();
attachRealtime(httpServer);
httpServer.listen(port, () => console.log(`HRMS API listening on http://localhost:${port}`));
