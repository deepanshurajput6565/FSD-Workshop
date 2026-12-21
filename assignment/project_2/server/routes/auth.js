import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomBytes } from "node:crypto";
import { Employee, User } from "../models.js";
import { authenticate, publicUser } from "../middleware.js";

const router = Router();

function issueToken(user) {
  return jwt.sign({ sub: user.id, role: user.role }, process.env.JWT_SECRET, { expiresIn: "8h" });
}

router.post("/register", async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    if (!name?.trim() || !email?.trim() || typeof password !== "string" || password.length < 8) {
      return res.status(400).json({ message: "Name, email, and a password of at least 8 characters are required." });
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (await User.exists({ email: normalizedEmail })) {
      return res.status(409).json({ message: "An account with this email already exists." });
    }

    const user = await User.create({
      name: name.trim(),
      email: normalizedEmail,
      passwordHash: await bcrypt.hash(password, 12),
      role: "employee",
    });
    let employee;
    try {
      employee = await Employee.create({
        _id: user._id,
        user: user._id,
        employeeId: `EMP-${randomBytes(4).toString("hex").toUpperCase()}`,
      });
    } catch (error) {
      await User.deleteOne({ _id: user._id });
      throw error;
    }
    res.status(201).json({ token: issueToken(user), user: publicUser(user, employee) });
  } catch (error) {
    next(error);
  }
});

router.post("/login", async (req, res, next) => {
  try {
    const { email, password } = req.body;
    if (typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ message: "Email and password are required." });
    }
    const user = await User.findOne({ email: email.trim().toLowerCase() }).select("+passwordHash");
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      return res.status(401).json({ message: "Email or password is incorrect." });
    }
    if (user.status === "inactive") {
      return res.status(403).json({ message: "This account is inactive. Contact your HR administrator." });
    }
    const employee = await Employee.findOne({ user: user._id }).populate("department", "name");
    res.json({ token: issueToken(user), user: publicUser(user, employee) });
  } catch (error) {
    next(error);
  }
});

router.get("/me", authenticate, (req, res) => res.json({ user: publicUser(req.user, req.employee) }));

export default router;
