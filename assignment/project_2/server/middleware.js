import jwt from "jsonwebtoken";
import { Employee, User } from "./models.js";

export async function authenticate(req, res, next) {
  const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return res.status(401).json({ message: "Sign in to continue." });

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const user = await User.findById(payload.sub);
    if (!user) return res.status(401).json({ message: "This account no longer exists." });
    if (user.status === "inactive") return res.status(403).json({ message: "This account is inactive. Contact your HR administrator." });
    const employee = await Employee.findOne({ user: user._id })
      .populate("department", "name")
      .populate({ path: "manager", populate: { path: "user", select: "name" } });
    if (!employee) return res.status(403).json({ message: "This account has no employee profile. Contact your HR administrator." });
    req.user = user;
    req.employee = employee;
    next();
  } catch (error) {
    if (error.name === "TokenExpiredError" || error.name === "JsonWebTokenError") {
      return res.status(401).json({ message: "Your session has expired. Please sign in again." });
    }
    next(error);
  }
}

export function allowRoles(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: "You do not have permission to perform this action." });
    }
    next();
  };
}

export function publicUser(user, employee = null) {
  return {
    id: user.id,
    employeeId: employee?.employeeId,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    department: employee?.department ?? null,
    title: employee?.title ?? "Team member",
    phone: employee?.phone ?? "",
    startDate: employee?.startDate ?? null,
    avatarColor: employee?.avatarColor ?? "#dce9ff",
    manager: employee?.manager?.user ? { id: employee.manager.id, name: employee.manager.user.name } : null,
  };
}
