import { Router } from "express";
import bcrypt from "bcryptjs";
import multer from "multer";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import {
  Attendance,
  Department,
  Employee,
  LeaveRequest,
  Notification,
  Payroll,
  PerformanceReview,
  User,
} from "../models.js";
import { allowRoles, publicUser } from "../middleware.js";
import { sendLeaveDecisionEmail } from "../email.js";
import { disconnectUser, emitToUser } from "../realtime.js";
import {
  documentUploadDirectory,
  removeStoredDocument,
  uploadDocumentFile,
  validateDocumentContent,
} from "../documentStorage.js";

const router = Router();
const admin = allowRoles("admin");
const leadership = allowRoles("admin", "manager");
const leaveAllowances = { Casual: 12, Sick: 10, Earned: 15 };

function parseDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date;
}

function countWeekdays(startDate, endDate) {
  let days = 0;
  const date = new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth(), startDate.getUTCDate()));
  const lastDay = Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate());
  while (date.getTime() <= lastDay) {
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6) days += 1;
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return days;
}

function countWeekdaysInYear(startDate, endDate, year) {
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const yearEnd = new Date(Date.UTC(year, 11, 31));
  const rangeStart = startDate > yearStart ? startDate : yearStart;
  const rangeEnd = endDate < yearEnd ? endDate : yearEnd;
  return rangeStart > rangeEnd ? 0 : countWeekdays(rangeStart, rangeEnd);
}

async function getLeaveBalances(employeeId, year) {
  const yearStart = new Date(Date.UTC(year, 0, 1));
  const nextYear = new Date(Date.UTC(year + 1, 0, 1));
  const requests = await LeaveRequest.find({
    employee: employeeId,
    status: { $in: ["pending", "approved"] },
    startDate: { $lt: nextYear },
    endDate: { $gte: yearStart },
  }).select("type startDate endDate status");
  return Object.entries(leaveAllowances).map(([type, allowance]) => {
    const matching = requests.filter((request) => request.type === type);
    const approved = matching.filter((request) => request.status === "approved")
      .reduce((sum, request) => sum + countWeekdaysInYear(request.startDate, request.endDate, year), 0);
    const pending = matching.filter((request) => request.status === "pending")
      .reduce((sum, request) => sum + countWeekdaysInYear(request.startDate, request.endDate, year), 0);
    return {
      type,
      allowance,
      approved,
      pending,
      remaining: Math.max(0, allowance - approved - pending),
    };
  });
}

function payrollSlip(record) {
  const slip = record.toObject();
  slip.basicSalary ??= slip.basePay ?? 0;
  slip.allowances ??= slip.bonus ?? 0;
  slip.deductions ??= 0;
  delete slip.basePay;
  delete slip.bonus;
  if (record.employee?.user) {
    slip.employee = {
      id: record.employee.id,
      name: record.employee.user.name,
      employeeId: record.employee.employeeId,
    };
  }
  slip.grossPay = Math.round((slip.basicSalary + slip.allowances) * 100) / 100;
  slip.netPay = Math.round((slip.grossPay - slip.deductions) * 100) / 100;
  return slip;
}

async function managerTeamFilter(managerId) {
  const departmentIds = await Department.find({ manager: managerId }).distinct("_id");
  return { $or: [{ manager: managerId }, { department: { $in: departmentIds } }] };
}

function employeeQuery(query, includeSalary = false) {
  const employees = Employee.find(query);
  if (includeSalary) employees.select("+salary");
  return employees
    .populate("user", "name email role status")
    .populate("department", "name")
    .populate({ path: "manager", populate: { path: "user", select: "name email role status" } });
}

function publicEmployee(employee, includeSalary = false) {
  return {
    ...publicUser(employee.user, employee),
    ...(includeSalary ? { annualSalary: employee.salary } : {}),
  };
}

function publicDocument(document) {
  return {
    id: document.id,
    type: document.type,
    originalName: document.originalName,
    mimeType: document.mimeType,
    size: document.size,
    createdAt: document.createdAt,
  };
}

function publicDepartment(department) {
  const result = department.toObject();
  result.manager = department.manager?.user
    ? {
      id: department.manager.id,
      name: department.manager.user.name,
      email: department.manager.user.email,
      status: department.manager.user.status,
    }
    : null;
  return result;
}

function publicAttendance(record) {
  const result = record.toObject();
  result.employee = record.employee?.user
    ? { ...publicUser(record.employee.user, record.employee), employeeId: record.employee.employeeId }
    : null;
  return result;
}

function publicLeave(leave) {
  const result = leave.toObject();
  result.employee = leave.employee?.user
    ? { ...publicUser(leave.employee.user, leave.employee), employeeId: leave.employee.employeeId }
    : null;
  return result;
}

async function notifyUsers(userIds, message) {
  const recipients = [...new Set(userIds.filter(Boolean).map(String))];
  if (!recipients.length) return;
  const notifications = await Notification.insertMany(recipients.map((recipient) => ({ recipient, message })));
  for (const notification of notifications) {
    emitToUser(notification.recipient, "notification", notification.toObject());
  }
}

router.get("/dashboard", async (req, res, next) => {
  try {
    const ownTeam = req.user.role === "manager" ? await managerTeamFilter(req.employee._id) : {};
    const employeeScope = req.user.role === "employee"
      ? { _id: req.employee._id }
      : req.user.role === "manager" ? ownTeam : {};
    const [totalEmployees, activeEmployees] = await Promise.all([
      Employee.countDocuments(employeeScope),
      Employee.find(employeeScope).select("_id department user").populate("user", "status").lean(),
    ]);
    const enabledEmployees = activeEmployees.filter((employee) => employee.user?.status === "active");
    const employeeIds = enabledEmployees.map((employee) => employee._id);
    const employeeIdsForRecords = req.user.role === "employee" ? [req.employee._id] : employeeIds;
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
    const month = `${todayStart.getFullYear()}-${String(todayStart.getMonth() + 1).padStart(2, "0")}`;
    const weekStart = new Date(todayStart);
    weekStart.setDate(weekStart.getDate() - 6);
    const payrollMatch = { period: month };
    if (req.user.role !== "admin") payrollMatch.employee = { $in: employeeIdsForRecords };

    const departmentIds = [...new Set(enabledEmployees.map((employee) => employee.department?.toString()).filter(Boolean))];
    const [departmentDocs, todayRecords, weekRecords, pendingLeaves, payrollRows] = await Promise.all([
      Department.find({ _id: { $in: departmentIds } }).select("name"),
      Attendance.find({
        employee: { $in: employeeIds },
        date: { $gte: todayStart, $lt: tomorrowStart },
        checkIn: { $ne: null },
        status: { $in: ["present", "late"] },
      }).select("employee"),
      Attendance.find({
        employee: { $in: employeeIds },
        date: { $gte: weekStart, $lt: tomorrowStart },
        checkIn: { $ne: null },
        status: { $in: ["present", "late"] },
      }).select("employee date"),
      LeaveRequest.countDocuments({ employee: req.user.role === "admin" ? { $exists: true } : { $in: employeeIdsForRecords }, status: "pending" }),
      Payroll.aggregate([
        { $match: payrollMatch },
        { $group: {
          _id: null,
          basicSalary: { $sum: { $ifNull: ["$basicSalary", "$basePay"] } },
          allowances: { $sum: { $ifNull: ["$allowances", "$bonus"] } },
          deductions: { $sum: "$deductions" },
          slips: { $sum: 1 },
        } },
      ]),
    ]);
    const departmentNameById = new Map(departmentDocs.map((department) => [department.id, department.name]));
    const departmentCountsById = new Map();
    for (const employee of enabledEmployees) {
      if (!employee.department) continue;
      const id = employee.department.toString();
      departmentCountsById.set(id, (departmentCountsById.get(id) || 0) + 1);
    }
    const departmentCounts = [...departmentCountsById].map(([id, count]) => ({
      id,
      name: departmentNameById.get(id) || "Department",
      count,
    })).sort((a, b) => b.count - a.count);
    const presentToday = new Set(todayRecords.map((record) => record.employee.toString())).size;
    const trendByDay = new Map();
    for (const record of weekRecords) {
      const date = record.date;
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      if (!trendByDay.has(key)) trendByDay.set(key, new Set());
      trendByDay.get(key).add(record.employee.toString());
    }
    const attendanceTrend = [];
    for (let offset = 6; offset >= 0; offset -= 1) {
      const date = new Date(todayStart);
      date.setDate(date.getDate() - offset);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      const present = trendByDay.get(key)?.size || 0;
      attendanceTrend.push({
        date: key,
        label: date.toLocaleDateString("en-US", { weekday: "short" }),
        present,
        absent: Math.max(0, enabledEmployees.length - present),
        percentage: enabledEmployees.length ? Math.round((present / enabledEmployees.length) * 100) : 0,
      });
    }
    const payrollSummary = payrollRows[0] || { basicSalary: 0, allowances: 0, deductions: 0, slips: 0 };
    const monthlyPayroll = {
      period: month,
      basicSalary: payrollSummary.basicSalary,
      allowances: payrollSummary.allowances,
      deductions: payrollSummary.deductions,
      grossPay: Math.round((payrollSummary.basicSalary + payrollSummary.allowances) * 100) / 100,
      netPay: Math.round((payrollSummary.basicSalary + payrollSummary.allowances - payrollSummary.deductions) * 100) / 100,
      slips: payrollSummary.slips,
    };
    res.json({
      employees: totalEmployees,
      activeEmployees: enabledEmployees.length,
      departments: departmentCounts.length,
      departmentCounts,
      pendingLeaves,
      attendanceToday: presentToday,
      presentEmployees: presentToday,
      absentEmployees: Math.max(0, enabledEmployees.length - presentToday),
      attendanceTrend,
      monthlyPayroll,
      payrollTotal: monthlyPayroll.netPay,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/performance", async (req, res, next) => {
  try {
    let filter = {};
    if (req.user.role === "employee") {
      filter = { employee: req.employee._id, published: true };
    } else if (req.user.role === "manager") {
      const teamFilter = await managerTeamFilter(req.employee._id);
      const employeeIds = await Employee.find(teamFilter).distinct("_id");
      filter = {
        employee: { $in: employeeIds.filter((id) => String(id) !== String(req.employee._id)) },
      };
    }
    const reviews = await PerformanceReview.find(filter)
      .populate({ path: "employee", populate: { path: "user", select: "name" } })
      .populate("reviewer", "name")
      .sort({ period: -1, createdAt: -1 });
    res.json({ reviews });
  } catch (error) {
    next(error);
  }
});

router.post("/performance", leadership, async (req, res, next) => {
  try {
    const { employee: employeeId, period, rating, strengths, improvementAreas, goals = "" } = req.body;
    if (!employeeId || typeof period !== "string" || !/^\d{4}-Q[1-4]$/.test(period)) {
      return res.status(400).json({ message: "Employee and a valid quarter (YYYY-Q1 through YYYY-Q4) are required." });
    }
    if (!Number.isInteger(Number(rating)) || Number(rating) < 1 || Number(rating) > 5) {
      return res.status(400).json({ message: "Rating must be a whole number from 1 to 5." });
    }
    if (typeof strengths !== "string" || !strengths.trim() || strengths.trim().length > 2000
      || typeof improvementAreas !== "string" || !improvementAreas.trim() || improvementAreas.trim().length > 2000
      || typeof goals !== "string" || goals.trim().length > 2000) {
      return res.status(400).json({ message: "Provide strengths and improvement areas, each up to 2,000 characters; goals are optional." });
    }
    const employee = await Employee.findById(employeeId).populate("user", "name");
    if (!employee) return res.status(404).json({ message: "Employee not found." });
    if (req.user.role === "manager") {
      const teamFilter = await managerTeamFilter(req.employee._id);
      if (String(employee._id) === String(req.employee._id)
        || !(await Employee.exists({ _id: employee._id, ...teamFilter }))) {
        return res.status(403).json({ message: "You can only evaluate employees assigned to your team." });
      }
    }
    const review = await PerformanceReview.create({
      employee: employee._id,
      reviewer: req.user._id,
      period,
      rating: Number(rating),
      strengths: strengths.trim(),
      improvementAreas: improvementAreas.trim(),
      goals: goals.trim(),
    });
    await notifyUsers([employee.user._id], `Your performance review for ${period} is available.`);
    const savedReview = await PerformanceReview.findById(review._id)
      .populate({ path: "employee", populate: { path: "user", select: "name" } })
      .populate("reviewer", "name");
    res.status(201).json({ review: savedReview });
  } catch (error) {
    next(error);
  }
});

router.patch("/performance/:id", leadership, async (req, res, next) => {
  try {
    const review = await PerformanceReview.findById(req.params.id);
    if (!review) return res.status(404).json({ message: "Performance review not found." });
    if (req.user.role !== "admin" && String(review.reviewer) !== String(req.user._id)) {
      return res.status(403).json({ message: "You can only edit a review you created." });
    }
    if (req.user.role === "manager") {
      const teamFilter = await managerTeamFilter(req.employee._id);
      if (!(await Employee.exists({ _id: review.employee, ...teamFilter }))) {
        return res.status(403).json({ message: "You can only edit reviews for employees currently assigned to your team." });
      }
    }
    const allowedFields = ["rating", "strengths", "improvementAreas", "goals", "published"];
    const updates = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowedFields.includes(key)));
    if (!Object.keys(updates).length) return res.status(400).json({ message: "Provide fields to update." });
    if ("rating" in updates
      && (!Number.isInteger(Number(updates.rating)) || Number(updates.rating) < 1 || Number(updates.rating) > 5)) {
      return res.status(400).json({ message: "Rating must be a whole number from 1 to 5." });
    }
    for (const field of ["strengths", "improvementAreas", "goals"]) {
      if (field in updates && (typeof updates[field] !== "string" || updates[field].trim().length > 2000
        || (field !== "goals" && !updates[field].trim()))) {
        return res.status(400).json({ message: `${field} must be text of up to 2,000 characters${field === "goals" ? "" : " and cannot be empty"}.` });
      }
      if (field in updates) updates[field] = updates[field].trim();
    }
    if ("published" in updates && typeof updates.published !== "boolean") {
      return res.status(400).json({ message: "Published must be true or false." });
    }
    Object.assign(review, updates, "rating" in updates ? { rating: Number(updates.rating) } : {});
    await review.save();
    const savedReview = await PerformanceReview.findById(review._id)
      .populate({ path: "employee", populate: { path: "user", select: "name" } })
      .populate("reviewer", "name");
    res.json({ review: savedReview });
  } catch (error) {
    next(error);
  }
});

router.get("/employees", async (req, res, next) => {
  try {
    const query = req.user.role === "employee"
      ? { _id: req.employee._id }
      : req.user.role === "manager" ? await managerTeamFilter(req.employee._id) : {};
    const employees = await employeeQuery(query, req.user.role === "admin").sort({ createdAt: 1 });
    employees.sort((a, b) => a.user.name.localeCompare(b.user.name));
    res.json({ employees: employees.map((employee) => publicEmployee(employee, req.user.role === "admin")) });
  } catch (error) {
    next(error);
  }
});

router.get("/employees/:id", async (req, res, next) => {
  try {
    const employee = await employeeQuery({ _id: req.params.id }, req.user.role === "admin").findOne();
    if (!employee) return res.status(404).json({ message: "Employee not found." });
    const isSelf = String(employee.user._id) === String(req.user._id);
    const isManager = req.user.role === "manager" && (
      String(employee.manager?._id) === String(req.employee._id)
      || await Department.exists({ _id: employee.department?._id, manager: req.employee._id })
    );
    if (req.user.role !== "admin" && !isSelf && !isManager) {
      return res.status(403).json({ message: "You can only view your own profile or your assigned team." });
    }
    const details = publicEmployee(employee, req.user.role === "admin");
    if (req.user.role === "admin") details.salary = employee.salary;
    if (req.user.role === "admin" || isSelf) {
      details.documents = employee.documents.map(publicDocument);
    }
    res.json({ employee: details });
  } catch (error) {
    next(error);
  }
});

function receiveDocument(req, res, next) {
  uploadDocumentFile(req, res, (error) => {
    if (!error) return next();
    if (error instanceof multer.MulterError || error.message === "Upload a PDF, JPG, JPEG, or PNG document.") {
      return res.status(400).json({ message: error.message });
    }
    next(error);
  });
}

async function findDocumentOwner(req, res) {
  const employee = await Employee.findById(req.params.id);
  if (!employee) {
    res.status(404).json({ message: "Employee not found." });
    return null;
  }
  if (req.user.role !== "admin" && String(employee.user) !== String(req.user._id)) {
    res.status(403).json({ message: "You can only access documents on your own profile." });
    return null;
  }
  return employee;
}

router.get("/employees/:id/documents", async (req, res, next) => {
  try {
    const employee = await findDocumentOwner(req, res);
    if (!employee) return;
    res.json({ documents: employee.documents.map(publicDocument) });
  } catch (error) {
    next(error);
  }
});

router.post("/employees/:id/documents", receiveDocument, async (req, res, next) => {
  try {
    const employee = await findDocumentOwner(req, res);
    if (!employee) {
      if (req.file) await removeStoredDocument(req.file.filename);
      return;
    }
    if (!req.file) return res.status(400).json({ message: "Choose a document to upload." });
    const originalName = req.file.originalname.split(/[\\/]/).pop();
    if (!["resume", "id-proof"].includes(req.body.type) || originalName.length > 255) {
      await removeStoredDocument(req.file.filename);
      return res.status(400).json({ message: "Choose Resume or ID proof and provide a filename up to 255 characters." });
    }
    if (employee.documents.length >= 10) {
      await removeStoredDocument(req.file.filename);
      return res.status(400).json({ message: "Each employee can store up to 10 documents." });
    }
    if (!(await validateDocumentContent(req.file))) {
      await removeStoredDocument(req.file.filename);
      return res.status(400).json({ message: "The uploaded file content does not match its PDF or image type." });
    }
    employee.documents.push({
      type: req.body.type,
      originalName,
      storageName: req.file.filename,
      mimeType: req.file.mimetype,
      size: req.file.size,
      uploadedBy: req.user._id,
    });
    try {
      await employee.save();
    } catch (error) {
      try {
        await removeStoredDocument(req.file.filename);
      } catch (cleanupError) {
        console.error("Could not remove a failed document upload:", cleanupError);
      }
      throw error;
    }
    const document = employee.documents.at(-1);
    res.status(201).json({ document: publicDocument(document) });
  } catch (error) {
    next(error);
  }
});

router.get("/employees/:id/documents/:documentId", async (req, res, next) => {
  try {
    const employee = await findDocumentOwner(req, res);
    if (!employee) return;
    const document = employee.documents.id(req.params.documentId);
    if (!document) return res.status(404).json({ message: "Document not found." });
    const filePath = resolve(documentUploadDirectory, document.storageName);
    if (dirname(filePath) !== documentUploadDirectory) {
      return res.status(404).json({ message: "Document not found." });
    }
    res.download(filePath, document.originalName, (error) => {
      if (error && !res.headersSent) next(error);
      else if (error) console.error("Document download failed after response began:", error);
    });
  } catch (error) {
    next(error);
  }
});

router.delete("/employees/:id/documents/:documentId", async (req, res, next) => {
  try {
    const employee = await findDocumentOwner(req, res);
    if (!employee) return;
    const document = employee.documents.id(req.params.documentId);
    if (!document) return res.status(404).json({ message: "Document not found." });
    try {
      await removeStoredDocument(document.storageName);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    employee.documents.pull(document._id);
    await employee.save();
    res.json({ message: "Document deleted." });
  } catch (error) {
    next(error);
  }
});

router.post("/employees", admin, async (req, res, next) => {
  try {
    const { name, email, title, department, manager, role, phone, salary, startDate } = req.body;
    if (!name?.trim() || !email?.trim() || !title?.trim()) {
      return res.status(400).json({ message: "Name, email, and job title are required." });
    }
    if (department && !(await Department.exists({ _id: department }))) {
      return res.status(400).json({ message: "Selected department does not exist." });
    }
    if (manager) {
      const managerProfile = await Employee.findById(manager).populate("user", "role status");
      if (!managerProfile || managerProfile.user.role !== "manager" || managerProfile.user.status !== "active") {
        return res.status(400).json({ message: "Select an active manager account." });
      }
    }
    if (salary !== undefined && (!Number.isFinite(Number(salary)) || Number(salary) < 0)) {
      return res.status(400).json({ message: "Salary must be a non-negative number." });
    }
    const temporaryPassword = randomBytes(12).toString("base64url");
    const user = await User.create({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      role: ["admin", "manager", "employee"].includes(role) ? role : "employee",
      status: "active",
      passwordHash: await bcrypt.hash(temporaryPassword, 12),
    });
    let employee;
    try {
      employee = await Employee.create({
        _id: user._id,
        user: user._id,
        title: title.trim(),
        department: department || null,
        manager: manager || null,
        phone: phone?.trim() ?? "",
        salary: Number(salary) || 0,
        ...(startDate ? { startDate } : {}),
        employeeId: `EMP-${randomBytes(4).toString("hex").toUpperCase()}`,
      });
    } catch (error) {
      await User.deleteOne({ _id: user._id });
      throw error;
    }
    const result = await employeeQuery({ _id: employee._id }).findOne();
    res.status(201).json({ employee: publicEmployee(result), temporaryPassword });
  } catch (error) {
    next(error);
  }
});

const updateEmployee = async (req, res, next) => {
  try {
    const employee = await Employee.findById(req.params.id).populate("user", "name email role status");
    if (!employee) return res.status(404).json({ message: "Employee not found." });
    const userFields = ["name", "email", "role", "status"];
    const profileFields = ["title", "department", "manager", "phone", "salary", "startDate"];
    const userUpdates = Object.fromEntries(Object.entries(req.body).filter(([key]) => userFields.includes(key)));
    const profileUpdates = Object.fromEntries(Object.entries(req.body).filter(([key]) => profileFields.includes(key)));
    if (!Object.keys(userUpdates).length && !Object.keys(profileUpdates).length) {
      return res.status(400).json({ message: "Provide at least one employee field to update." });
    }
    if ("name" in userUpdates && (typeof userUpdates.name !== "string" || !userUpdates.name.trim())) {
      return res.status(400).json({ message: "Name cannot be empty." });
    }
    if ("title" in profileUpdates && (typeof profileUpdates.title !== "string" || !profileUpdates.title.trim())) {
      return res.status(400).json({ message: "Designation cannot be empty." });
    }
    if ("email" in userUpdates) {
      if (typeof userUpdates.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(userUpdates.email.trim())) {
        return res.status(400).json({ message: "Provide a valid email address." });
      }
      userUpdates.email = userUpdates.email.trim().toLowerCase();
    }
    if ("role" in userUpdates && !["admin", "manager", "employee"].includes(userUpdates.role)) {
      return res.status(400).json({ message: "Role must be admin, manager, or employee." });
    }
    if ("status" in userUpdates && !["active", "inactive"].includes(userUpdates.status)) {
      return res.status(400).json({ message: "Status must be active or inactive." });
    }
    if (String(employee.user._id) === String(req.user._id) && userUpdates.status === "inactive") {
      return res.status(400).json({ message: "You cannot deactivate your own administrator account." });
    }
    if ("salary" in profileUpdates && (!Number.isFinite(Number(profileUpdates.salary)) || Number(profileUpdates.salary) < 0)) {
      return res.status(400).json({ message: "Salary must be a non-negative number." });
    }
    if ("department" in profileUpdates && profileUpdates.department && !(await Department.exists({ _id: profileUpdates.department }))) {
      return res.status(400).json({ message: "Selected department does not exist." });
    }
    if ("manager" in profileUpdates && profileUpdates.manager) {
      if (String(profileUpdates.manager) === String(req.params.id)) {
        return res.status(400).json({ message: "An employee cannot be their own manager." });
      }
      const manager = await Employee.findById(profileUpdates.manager).populate("user", "role status");
      if (!manager || manager.user.role !== "manager" || manager.user.status !== "active") {
        return res.status(400).json({ message: "Select an active manager account." });
      }
    }
    if ("name" in userUpdates) userUpdates.name = userUpdates.name.trim();
    if ("title" in profileUpdates) profileUpdates.title = profileUpdates.title.trim();
    if ("phone" in profileUpdates) profileUpdates.phone = profileUpdates.phone.trim();
    if ("department" in profileUpdates && !profileUpdates.department) profileUpdates.department = null;
    if ("manager" in profileUpdates && !profileUpdates.manager) profileUpdates.manager = null;
    if ("salary" in profileUpdates) profileUpdates.salary = Number(profileUpdates.salary);
    await Promise.all([
      Object.keys(userUpdates).length
        ? User.findByIdAndUpdate(employee.user._id, userUpdates, { new: true, runValidators: true })
        : Promise.resolve(employee.user),
      Object.keys(profileUpdates).length
        ? Employee.findByIdAndUpdate(employee._id, profileUpdates, { new: true, runValidators: true })
        : Promise.resolve(employee),
    ]);
    if (userUpdates.status === "inactive") disconnectUser(employee.user._id);
    if (userUpdates.role && userUpdates.role !== "manager") {
      await Promise.all([
        Employee.updateMany({ manager: employee._id }, { $set: { manager: null } }),
        Department.updateMany({ manager: employee._id }, { $set: { manager: null } }),
      ]);
    }
    const updatedEmployee = await employeeQuery({ _id: employee._id }, req.user.role === "admin").findOne();
    res.json({ employee: publicEmployee(updatedEmployee, true) });
  } catch (error) {
    next(error);
  }
};
router.patch("/employees/:id", admin, updateEmployee);
router.put("/employees/:id", admin, updateEmployee);

router.delete("/employees/:id", admin, async (req, res, next) => {
  try {
    const employee = await Employee.findById(req.params.id);
    if (!employee) return res.status(404).json({ message: "Employee not found." });
    if (String(employee.user) === String(req.user._id)) {
      return res.status(400).json({ message: "You cannot delete your own administrator account." });
    }
    disconnectUser(employee.user);
    for (const document of employee.documents) {
      try {
        await removeStoredDocument(document.storageName);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    await Promise.all([
      Employee.updateMany({ manager: employee._id }, { $set: { manager: null } }),
      Department.updateMany({ manager: employee._id }, { $set: { manager: null } }),
      User.deleteOne({ _id: employee.user }),
      Employee.deleteOne({ _id: employee._id }),
    ]);
    res.json({ message: "Employee account deleted. Historical attendance, leave, and payroll records are retained." });
  } catch (error) {
    next(error);
  }
});

router.get("/departments", async (_req, res, next) => {
  try {
    const departments = await Department.find()
      .populate({ path: "manager", populate: { path: "user", select: "name email role status" } })
      .sort({ name: 1 });
    res.json({ departments: departments.map(publicDepartment) });
  } catch (error) {
    next(error);
  }
});

router.post("/departments", admin, async (req, res, next) => {
  try {
    const { name, description = "", manager } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: "Department name is required." });
    if (typeof description !== "string") return res.status(400).json({ message: "Department description must be text." });
    if (manager) {
      const managerEmployee = await Employee.findById(manager).populate("user", "role status");
      if (!managerEmployee || managerEmployee.user.role !== "manager" || managerEmployee.user.status !== "active") {
        return res.status(400).json({ message: "Select an active manager account." });
      }
    }
    const department = await Department.create({ name: name.trim(), description: description.trim(), manager: manager || null });
    await department.populate({ path: "manager", populate: { path: "user", select: "name email role status" } });
    res.status(201).json({ department: publicDepartment(department) });
  } catch (error) {
    next(error);
  }
});

router.patch("/departments/:id", admin, async (req, res, next) => {
  try {
    const allowed = ["name", "description", "manager"];
    const updates = Object.fromEntries(Object.entries(req.body).filter(([key]) => allowed.includes(key)));
    if (!Object.keys(updates).length) return res.status(400).json({ message: "Provide at least one department field to update." });
    if ("name" in updates) {
      if (typeof updates.name !== "string" || !updates.name.trim()) {
        return res.status(400).json({ message: "Department name cannot be empty." });
      }
      updates.name = updates.name.trim();
    }
    if ("description" in updates) {
      if (typeof updates.description !== "string") return res.status(400).json({ message: "Department description must be text." });
      updates.description = updates.description.trim();
    }
    const currentDepartment = await Department.findById(req.params.id).select("manager");
    if (!currentDepartment) return res.status(404).json({ message: "Department not found." });
    const managerIsUnchanged = "manager" in updates
      && String(updates.manager || "") === String(currentDepartment.manager || "");
    if ("manager" in updates && updates.manager && !managerIsUnchanged) {
      const manager = await Employee.findById(updates.manager).populate("user", "role status");
      if (!manager || manager.user.role !== "manager" || manager.user.status !== "active") {
        return res.status(400).json({ message: "Select an active manager account." });
      }
    }
    if ("manager" in updates && !updates.manager) updates.manager = null;
    const department = await Department.findByIdAndUpdate(req.params.id, updates, {
      new: true,
      runValidators: true,
    }).populate({ path: "manager", populate: { path: "user", select: "name email role status" } });
    if (!department) return res.status(404).json({ message: "Department not found." });
    res.json({ department: publicDepartment(department) });
  } catch (error) {
    next(error);
  }
});

router.get("/attendance", async (req, res, next) => {
  try {
    const month = String(req.query.month || new Date().toISOString().slice(0, 7));
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      return res.status(400).json({ message: "Month must use the YYYY-MM format." });
    }
    const [year, monthNumber] = month.split("-").map(Number);
    const start = new Date(year, monthNumber - 1, 1);
    const end = new Date(year, monthNumber, 1);
    const todayStart = new Date();
    todayStart.setHours(0, 0, 0, 0);
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
    let employeeFilter = {};
    if (req.user.role === "employee") {
      employeeFilter = { employee: req.employee._id };
    } else if (req.user.role === "manager") {
      const teamFilter = await managerTeamFilter(req.employee._id);
      const teamIds = await Employee.find({
        $or: [{ _id: req.employee._id }, ...teamFilter.$or],
      }).distinct("_id");
      employeeFilter = { employee: { $in: teamIds } };
    }
    const [records, todayAttendance] = await Promise.all([
      Attendance.find({ ...employeeFilter, date: { $gte: start, $lt: end } })
        .populate({
          path: "employee",
          populate: [
            { path: "user", select: "name email role status" },
            { path: "department", select: "name" },
          ],
        })
        .sort({ date: -1 }),
      Attendance.findOne({ employee: req.employee._id, date: { $gte: todayStart, $lt: tomorrowStart } }),
    ]);
    let totalMilliseconds = 0;
    let completedDays = 0;
    const attendance = records.map((record) => {
      const startTime = record.checkIn?.getTime();
      const endTime = record.checkOut?.getTime();
      const milliseconds = startTime && endTime ? Math.max(0, endTime - startTime) : 0;
      if (startTime && endTime) {
        totalMilliseconds += milliseconds;
        completedDays += 1;
      }
      return {
        ...publicAttendance(record),
        workingHours: Math.round((milliseconds / 3_600_000) * 100) / 100,
      };
    });
    const reportHours = Math.round((totalMilliseconds / 3_600_000) * 100) / 100;
    res.json({
      attendance,
      report: {
        month,
        totalRecords: attendance.length,
        presentDays: attendance.filter((record) => record.status === "present").length,
        lateDays: attendance.filter((record) => record.status === "late").length,
        absentDays: attendance.filter((record) => record.status === "absent").length,
        completedDays,
        workingHours: reportHours,
        averageHours: completedDays ? Math.round((reportHours / completedDays) * 100) / 100 : 0,
        todayAttendance,
      },
    });
  } catch (error) {
    next(error);
  }
});

const checkIn = async (req, res, next) => {
  try {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const existing = await Attendance.findOne({ employee: req.employee._id, date: { $gte: start, $lt: end } });
    if (existing?.checkIn) return res.status(409).json({ message: "You have already checked in today." });
    const record = existing ?? new Attendance({ employee: req.employee._id, date: start });
    record.checkIn = new Date();
    record.status = record.checkIn.getHours() >= 9 ? "late" : "present";
    await record.save();
    res.status(201).json({ attendance: record });
  } catch (error) {
    next(error);
  }
};
router.post("/attendance/check-in", checkIn);
router.post("/attendance/checkin", checkIn);

const checkOut = async (req, res, next) => {
  try {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    const record = await Attendance.findOne({ employee: req.employee._id, date: { $gte: start, $lt: end } });
    if (!record?.checkIn) return res.status(400).json({ message: "Check in before checking out." });
    if (record.checkOut) return res.status(409).json({ message: "You have already checked out today." });
    record.checkOut = new Date();
    await record.save();
    res.json({ attendance: record });
  } catch (error) {
    next(error);
  }
};
router.post("/attendance/check-out", checkOut);
router.post("/attendance/checkout", checkOut);

router.get("/leaves", async (req, res, next) => {
  try {
    let filter = {};
    if (req.user.role === "employee") {
      filter = { employee: req.employee._id };
    } else if (req.user.role === "manager") {
      const teamFilter = await managerTeamFilter(req.employee._id);
      const teamIds = await Employee.find({
        $or: [{ _id: req.employee._id }, ...teamFilter.$or],
      }).distinct("_id");
      filter = { employee: { $in: teamIds } };
    }
    const leaves = await LeaveRequest.find(filter)
      .populate({ path: "employee", populate: { path: "user", select: "name email role status" } })
      .populate("reviewedBy", "name")
      .sort({ createdAt: -1 });
    res.json({ leaves: leaves.map(publicLeave) });
  } catch (error) {
    next(error);
  }
});

router.get("/leaves/balance", async (req, res, next) => {
  try {
    const requestedYear = req.query.year === undefined ? new Date().getFullYear() : Number(req.query.year);
    if (!Number.isInteger(requestedYear) || requestedYear < 1970 || requestedYear > 9998) {
      return res.status(400).json({ message: "Year must be a valid four-digit calendar year." });
    }
    const balances = await getLeaveBalances(req.employee._id, requestedYear);
    res.json({
      year: requestedYear,
      balances,
      totalRemaining: balances.reduce((sum, balance) => sum + balance.remaining, 0),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/leaves", async (req, res, next) => {
  try {
    const { type, startDate, endDate, reason } = req.body;
    const start = parseDateOnly(startDate);
    const end = parseDateOnly(endDate);
    if (!Object.hasOwn(leaveAllowances, type) || !start || !end || typeof reason !== "string" || !reason.trim() || reason.trim().length > 500 || end < start) {
      return res.status(400).json({ message: "Provide a leave type, valid date range, and reason (up to 500 characters)." });
    }
    if (end.getTime() - start.getTime() > 366 * 24 * 60 * 60 * 1000) {
      return res.status(400).json({ message: "A leave request cannot be longer than one year." });
    }
    const days = countWeekdays(start, end);
    if (!days) return res.status(400).json({ message: "Leave duration must include at least one weekday." });
    for (let year = start.getUTCFullYear(); year <= end.getUTCFullYear(); year += 1) {
      const requestedDays = countWeekdaysInYear(start, end, year);
      if (!requestedDays) continue;
      const balance = (await getLeaveBalances(req.employee._id, year)).find((item) => item.type === type);
      if (requestedDays > balance.remaining) {
        return res.status(400).json({
          message: `This request exceeds your ${type} balance for ${year}. ${balance.remaining} weekday${balance.remaining === 1 ? "" : "s"} remain.`,
        });
      }
    }
    const leave = await LeaveRequest.create({
      employee: req.employee._id,
      type,
      startDate: start,
      endDate: end,
      days,
      reason: reason.trim(),
    });
    const department = req.employee.department
      ? await Department.findById(req.employee.department._id).select("manager")
      : null;
    await notifyUsers(
      [req.employee.manager?._id, department?.manager],
      `${req.user.name} submitted a ${type.toLowerCase()} leave request.`,
    );
    const savedLeave = await LeaveRequest.findById(leave._id)
      .populate({ path: "employee", populate: { path: "user", select: "name email role status" } });
    res.status(201).json({ leave: publicLeave(savedLeave) });
  } catch (error) {
    next(error);
  }
});

const reviewLeave = async (req, res, next) => {
  try {
    if (!["approved", "rejected"].includes(req.body.status)) {
      return res.status(400).json({ message: "Status must be approved or rejected." });
    }
    const leave = await LeaveRequest.findById(req.params.id)
      .populate({ path: "employee", populate: { path: "user", select: "name email role status" } });
    if (!leave) return res.status(404).json({ message: "Leave request not found." });
    if (req.user.role === "manager" && !(await Employee.exists({
      _id: leave.employee._id,
      ...await managerTeamFilter(req.employee._id),
    }))) {
      return res.status(403).json({ message: "You can only review leave requests from your team." });
    }
    if (req.user.role === "manager" && String(leave.employee._id) === String(req.employee._id)) {
      return res.status(403).json({ message: "You cannot review your own leave request." });
    }
    if (leave.status !== "pending") return res.status(409).json({ message: "This leave request has already been reviewed." });
    leave.status = req.body.status;
    leave.reviewedBy = req.user._id;
    await leave.save();
    await notifyUsers(
      [leave.employee.user._id],
      `Your ${leave.type.toLowerCase()} leave request was ${leave.status}.`,
    );
    try {
      await sendLeaveDecisionEmail({
        to: leave.employee.user.email,
        employeeName: leave.employee.user.name,
        type: leave.type,
        status: leave.status,
        startDate: leave.startDate,
        endDate: leave.endDate,
      });
    } catch (error) {
      console.error("Could not send leave decision email:", error);
    }
    res.json({ leave: publicLeave(leave) });
  } catch (error) {
    next(error);
  }
};
router.patch("/leaves/:id", leadership, reviewLeave);
router.put("/leaves/:id/status", leadership, reviewLeave);

router.get("/payroll", async (req, res, next) => {
  try {
    const filter = req.user.role === "employee" ? { employee: req.employee._id } :
      req.user.role === "manager"
        ? { employee: { $in: await Employee.find(await managerTeamFilter(req.employee._id)).distinct("_id") } }
        : {};
    const payroll = await Payroll.find(filter)
      .populate({ path: "employee", populate: { path: "user", select: "name email role status" } })
      .sort({ period: -1 });
    res.json({ payroll: payroll.map(payrollSlip) });
  } catch (error) {
    next(error);
  }
});

router.post("/payroll", admin, async (req, res, next) => {
  try {
    const { employee, period, allowances = 0, deductions = 0 } = req.body;
    if (!employee || typeof period !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      return res.status(400).json({ message: "Employee and a valid monthly pay period (YYYY-MM) are required." });
    }
    const rawAllowances = Number(allowances);
    const rawDeductions = Number(deductions);
    if (!Number.isFinite(rawAllowances) || rawAllowances < 0 || !Number.isFinite(rawDeductions) || rawDeductions < 0) {
      return res.status(400).json({ message: "Allowances and deductions must be non-negative amounts." });
    }
    const allowanceAmount = Math.round(rawAllowances * 100) / 100;
    const deductionAmount = Math.round(rawDeductions * 100) / 100;
    const employeeRecord = await Employee.findById(employee).select("+salary").populate("user", "name");
    if (!employeeRecord) return res.status(404).json({ message: "Employee not found." });
    if (!Number.isFinite(employeeRecord.salary) || employeeRecord.salary <= 0) {
      return res.status(400).json({ message: "Set a positive annual salary on the employee profile before generating a salary slip." });
    }
    const basicSalary = Math.round((employeeRecord.salary / 12) * 100) / 100;
    if (deductionAmount > basicSalary + allowanceAmount) {
      return res.status(400).json({ message: "Deductions cannot exceed basic salary plus allowances." });
    }
    const payroll = await Payroll.create({
      employee,
      period,
      basicSalary,
      allowances: allowanceAmount,
      deductions: deductionAmount,
    });
    await notifyUsers(
      [employeeRecord.user._id],
      `Your salary slip for ${period} is ready.`,
    );
    await payroll.populate({ path: "employee", populate: { path: "user", select: "name email role status" } });
    res.status(201).json({ payroll: payrollSlip(payroll) });
  } catch (error) {
    next(error);
  }
});

router.patch("/payroll/:id/pay", admin, async (req, res, next) => {
  try {
    const payroll = await Payroll.findByIdAndUpdate(
      req.params.id,
      { status: "paid", paidAt: new Date() },
      { new: true },
    ).populate({ path: "employee", populate: { path: "user", select: "name email role status" } });
    if (!payroll) return res.status(404).json({ message: "Payroll record not found." });
    await notifyUsers([payroll.employee.user._id], `Your ${payroll.period} salary has been marked as paid.`);
    res.json({ payroll: payrollSlip(payroll) });
  } catch (error) {
    next(error);
  }
});

router.get("/notifications", async (req, res, next) => {
  try {
    const [notifications, unreadCount] = await Promise.all([
      Notification.find({ recipient: req.user._id }).sort({ createdAt: -1 }).limit(50),
      Notification.countDocuments({ recipient: req.user._id, read: false }),
    ]);
    res.json({
      notifications,
      unreadCount,
    });
  } catch (error) {
    next(error);
  }
});

router.patch("/notifications/read-all", async (req, res, next) => {
  try {
    await Notification.updateMany(
      { recipient: req.user._id, read: false },
      { $set: { read: true, readAt: new Date() } },
    );
    res.json({ message: "Notifications marked as read." });
  } catch (error) {
    next(error);
  }
});

router.patch("/notifications/:id/read", async (req, res, next) => {
  try {
    const notification = await Notification.findOneAndUpdate(
      { _id: req.params.id, recipient: req.user._id },
      { $set: { read: true, readAt: new Date() } },
      { new: true },
    );
    if (!notification) return res.status(404).json({ message: "Notification not found." });
    res.json({ notification });
  } catch (error) {
    next(error);
  }
});

router.use((req, res) => res.status(404).json({ message: `No HR route for ${req.method} ${req.path}` }));

export default router;
