import mongoose from "mongoose";
import { randomBytes } from "node:crypto";

const { Schema, model } = mongoose;

const employeeDocumentSchema = new Schema(
  {
    type: { type: String, enum: ["resume", "id-proof"], required: true },
    originalName: { type: String, required: true, maxlength: 255 },
    storageName: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, min: 1, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);

const userSchema = new Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ["admin", "manager", "employee"], default: "employee" },
    status: { type: String, enum: ["active", "inactive"], default: "active" },
  },
  { timestamps: true },
);

const employeeSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    department: { type: Schema.Types.ObjectId, ref: "Department", default: null },
    manager: { type: Schema.Types.ObjectId, ref: "Employee", default: null },
    title: { type: String, trim: true, default: "Team member" },
    employeeId: { type: String, required: true, unique: true },
    phone: { type: String, trim: true, default: "" },
    startDate: { type: Date, default: Date.now },
    salary: { type: Number, min: 0, default: 0, select: false },
    avatarColor: { type: String, default: "#dce9ff" },
    documents: { type: [employeeDocumentSchema], default: [] },
  },
  { timestamps: true },
);

const departmentSchema = new Schema(
  {
    name: { type: String, required: true, unique: true, trim: true },
    description: { type: String, trim: true, default: "" },
    manager: { type: Schema.Types.ObjectId, ref: "Employee", default: null },
  },
  { timestamps: true },
);

const attendanceSchema = new Schema(
  {
    employee: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    date: { type: Date, required: true, default: Date.now },
    checkIn: { type: Date, default: null },
    checkOut: { type: Date, default: null },
    status: { type: String, enum: ["present", "late", "absent"], default: "present" },
  },
  { timestamps: true },
);
attendanceSchema.index({ employee: 1, date: 1 }, { unique: true });

const leaveSchema = new Schema(
  {
    employee: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    type: { type: String, enum: ["Casual", "Sick", "Earned"], required: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    days: { type: Number, min: 1, required: true },
    reason: { type: String, required: true, trim: true, maxlength: 500 },
    status: { type: String, enum: ["pending", "approved", "rejected"], default: "pending" },
    reviewedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true },
);

const payrollSchema = new Schema(
  {
    employee: { type: Schema.Types.ObjectId, ref: "Employee", required: true },
    period: { type: String, required: true, trim: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
    basicSalary: { type: Number, min: 0, required: true },
    allowances: { type: Number, min: 0, default: 0 },
    deductions: { type: Number, min: 0, default: 0 },
    basePay: { type: Number, min: 0 },
    bonus: { type: Number, min: 0 },
    status: { type: String, enum: ["pending", "paid"], default: "pending" },
    paidAt: { type: Date, default: null },
  },
  { timestamps: true },
);
payrollSchema.index({ employee: 1, period: 1 }, { unique: true });

const notificationSchema = new Schema(
  {
    recipient: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    message: { type: String, required: true, trim: true, maxlength: 500 },
    read: { type: Boolean, default: false },
    readAt: { type: Date, default: null },
  },
  { timestamps: true },
);

const performanceReviewSchema = new Schema(
  {
    employee: { type: Schema.Types.ObjectId, ref: "Employee", required: true, index: true },
    reviewer: { type: Schema.Types.ObjectId, ref: "User", required: true },
    period: { type: String, required: true, match: /^\d{4}-Q[1-4]$/ },
    rating: { type: Number, min: 1, max: 5, required: true },
    strengths: { type: String, required: true, trim: true, maxlength: 2000 },
    improvementAreas: { type: String, required: true, trim: true, maxlength: 2000 },
    goals: { type: String, trim: true, maxlength: 2000, default: "" },
    published: { type: Boolean, default: true },
  },
  { timestamps: true },
);
performanceReviewSchema.index({ employee: 1, period: 1 }, { unique: true });

export const User = model("User", userSchema);
export const Employee = model("Employee", employeeSchema);
export const Department = model("Department", departmentSchema);
export const Attendance = model("Attendance", attendanceSchema);
export const LeaveRequest = model("LeaveRequest", leaveSchema);
export const Payroll = model("Payroll", payrollSchema);
export const Notification = model("Notification", notificationSchema);
export const PerformanceReview = model("PerformanceReview", performanceReviewSchema);

export async function migrateLegacyEmployeeProfiles() {
  const users = await User.collection.find({}).toArray();
  for (const user of users) {
    await Employee.updateOne(
      { user: user._id },
      {
        $setOnInsert: {
          _id: user._id,
          user: user._id,
          department: user.department ?? null,
          manager: user.manager ?? null,
          title: user.title || "Team member",
          employeeId: user.employeeId || `EMP-${randomBytes(4).toString("hex").toUpperCase()}`,
          phone: user.phone || "",
          startDate: user.startDate || user.createdAt || new Date(),
          salary: user.salary ?? 0,
          avatarColor: user.avatarColor || "#dce9ff",
        },
      },
      { upsert: true },
    );
  }
  const usersCollectionExists = await mongoose.connection.db
    .listCollections({ name: User.collection.name }, { nameOnly: true })
    .hasNext();
  if (usersCollectionExists) {
    const legacyEmployeeIdIndex = (await User.collection.indexes()).find(
      (index) => index.key.employeeId === 1 && index.unique,
    );
    if (legacyEmployeeIdIndex) await User.collection.dropIndex(legacyEmployeeIdIndex.name);
  }
  if (users.length) {
    await User.collection.updateMany({}, {
      $unset: {
        department: "",
        manager: "",
        title: "",
        employeeId: "",
        phone: "",
        startDate: "",
        salary: "",
        avatarColor: "",
      },
    });
  }
}
