import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import axios from "axios";
import { BrowserRouter, useLocation, useNavigate } from "react-router-dom";

const DashboardChart = lazy(() => import("./DashboardChart.jsx"));

const navItems = [
  { id: "overview", label: "Overview", icon: "◫" },
  { id: "employees", label: "Employees", icon: "♙" },
  { id: "attendance", label: "Attendance", icon: "◷" },
  { id: "leave", label: "Leave requests", icon: "▤" },
  { id: "payroll", label: "Payroll", icon: "＄" },
  { id: "departments", label: "Departments", icon: "▦" },
  { id: "performance", label: "Performance", icon: "★" },
];

const titleByPage = {
  overview: "Overview",
  employees: "People",
  attendance: "Attendance",
  leave: "Leave requests",
  payroll: "Payroll",
  departments: "Departments",
  performance: "Performance reviews",
};

function api(path, token, options = {}) {
  return axios({
    url: `/api${path}`,
    method: options.method || "GET",
    data: typeof FormData !== "undefined" && options.body instanceof FormData
      ? options.body
      : options.body ? JSON.parse(options.body) : undefined,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  })
    .then((response) => response.data)
    .catch((error) => {
      throw new Error(error.response?.data?.message || error.message || "Request failed.");
    });
}

function initials(name = "") {
  return name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

function formatDate(value, options = { month: "short", day: "numeric", year: "numeric" }) {
  return value ? new Date(value).toLocaleDateString("en-US", options) : "—";
}

function money(value) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value || 0);
}

function downloadEmployeeExcel(employees) {
  const rows = [
    ["Employee ID", "Name", "Email", "Designation", "Department", "Manager", "Status", "Phone", "Start date"],
    ...employees.map((employee) => [
      employee.employeeId,
      employee.name,
      employee.email,
      employee.title,
      employee.department?.name,
      employee.manager?.name,
      employee.status,
      employee.phone,
      employee.startDate ? new Date(employee.startDate).toISOString().slice(0, 10) : "",
    ]),
  ];
  const escapeXml = (value) => String(value ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
  const workbook = `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Worksheet ss:Name="Employees"><Table>
    ${rows.map((row) => `<Row>${row.map((cell) => `<Cell><Data ss:Type="String">${escapeXml(cell)}</Data></Cell>`).join("")}</Row>`).join("\n")}
  </Table></Worksheet>
</Workbook>`;
  const url = URL.createObjectURL(new Blob([workbook], { type: "application/vnd.ms-excel;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `employees-${currentMonthValue()}.xls`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function downloadSalarySlipPdf(slip, employeeName) {
  const { jsPDF } = await import("jspdf");
  const pdf = new jsPDF();
  const left = 20;
  let top = 24;
  pdf.setFontSize(20);
  pdf.setTextColor(78, 94, 227);
  pdf.text("PeopleDesk", left, top);
  top += 16;
  pdf.setTextColor(35, 40, 52);
  pdf.setFontSize(15);
  pdf.text(`Salary slip · ${slip.period}`, left, top);
  top += 10;
  pdf.setFontSize(10);
  pdf.text(`Employee: ${employeeName}`, left, top);
  top += 6;
  pdf.text(`Status: ${slip.status}`, left, top);
  top += 14;
  const rows = [
    ["Basic salary", money(slip.basicSalary)],
    ["Allowances", money(slip.allowances)],
    ["Gross pay", money(slip.grossPay)],
    ["Deductions", money(slip.deductions)],
    ["Net pay", money(slip.netPay)],
  ];
  rows.forEach(([label, amount], index) => {
    pdf.setFontSize(index === rows.length - 1 ? 12 : 10);
    pdf.setFont("helvetica", index === rows.length - 1 ? "bold" : "normal");
    pdf.text(label, left, top);
    pdf.text(amount, 190, top, { align: "right" });
    top += 11;
  });
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(9);
  pdf.setTextColor(120, 125, 137);
  pdf.text(`Generated for ${slip.period}${slip.paidAt ? ` · Paid ${formatDate(slip.paidAt)}` : " · Payment pending"}`, left, top + 8);
  pdf.save(`salary-slip-${slip.period}.pdf`);
}

function currentMonthValue() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
}

function formatWorkingHours(hours = 0) {
  const totalMinutes = Math.round(hours * 60);
  return `${Math.floor(totalMinutes / 60)}h ${String(totalMinutes % 60).padStart(2, "0")}m`;
}

function Avatar({ name, color = "#dce9ff", size = "" }) {
  return <span className={`avatar ${size}`} style={{ backgroundColor: color }}>{initials(name)}</span>;
}

function Login({ onLogin }) {
  const [mode, setMode] = useState("login");
  const [form, setForm] = useState({ name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const { token, user } = await api(`/auth/${mode}`, null, { method: "POST", body: JSON.stringify(form) });
      onLogin(token, user);
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <div className="auth-art">
        <div className="brand brand-light"><span className="brand-mark">p.</span> people<span>desk</span></div>
        <div className="art-copy">
          <div className="eyebrow">PEOPLE FIRST. ALWAYS.</div>
          <h1>Great work<br />starts with<br /><em>great people.</em></h1>
          <p>Everything your team needs to do their best work, all in one thoughtful place.</p>
        </div>
        <div className="art-note"><span className="online-dot" /> Your people, in sync.</div>
        <div className="art-orb orb-one" /><div className="art-orb orb-two" />
      </div>
      <section className="auth-panel">
        <div className="auth-mobile-brand"><span className="brand-mark">p.</span> people<span>desk</span></div>
        <div className="auth-form-wrap">
          <div className="auth-kicker">WELCOME {mode === "login" ? "BACK" : "TO PEOPLE DESK"}</div>
          <h2>{mode === "login" ? "Sign in to your account" : "Create your account"}</h2>
          <p className="muted">{mode === "login" ? "Your workspace is right where you left it." : "Join your team on PeopleDesk."}</p>
          <form onSubmit={submit} className="auth-form">
            {mode === "register" && <label>Full name<input autoComplete="name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Alex Morgan" /></label>}
            <label>Work email<input type="email" autoComplete="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="you@company.com" /></label>
            <label>Password<input type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={8} required value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} placeholder="At least 8 characters" /></label>
            {error && <div className="error-box">{error}</div>}
            <button className="button primary full" disabled={busy}>{busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"} <span>→</span></button>
          </form>
          <div className="auth-switch">{mode === "login" ? "New to PeopleDesk?" : "Already have an account?"} <button onClick={() => { setError(""); setMode(mode === "login" ? "register" : "login"); }}> {mode === "login" ? "Create an account" : "Sign in"}</button></div>
          <div className="auth-security"><span>◇</span> Secure sign-in · Your data stays private</div>
        </div>
        <div className="auth-footer">© 2025 PeopleDesk, Inc. <span>Privacy · Terms</span></div>
      </section>
    </main>
  );
}

function StatCard({ label, value, hint, icon, tone }) {
  return (
    <article className="stat-card">
      <div className={`stat-icon ${tone}`}>{icon}</div>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      <div className="stat-hint">{hint}</div>
    </article>
  );
}

function Status({ value }) {
  const normalized = (value || "pending").toLowerCase();
  return <span className={`status status-${normalized}`}>{normalized}</span>;
}

function Overview({ user, stats, employees, leaves, payroll, onNavigate }) {
  const recent = [...employees].slice(0, 5);
  const attendanceTrend = stats.attendanceTrend || [];
  const averageAttendance = attendanceTrend.length
    ? Math.round(attendanceTrend.reduce((sum, day) => sum + day.percentage, 0) / attendanceTrend.length)
    : 0;
  const departments = stats.departmentCounts || [];
  const payrollSummary = stats.monthlyPayroll || {};
  const todayLabel = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" }).toUpperCase();
  return (
    <>
      <div className="welcome-row">
        <div><div className="eyebrow">{todayLabel}</div><h1>Good morning, {user.name.split(" ")[0]} <span className="wave">✳</span></h1><p>Here’s what’s happening with your people today.</p></div>
        {user.role !== "employee" && <button className="button primary" onClick={() => onNavigate("employees")}><span>＋</span> Add employee</button>}
      </div>
      <div className="stats-grid">
        <StatCard label={user.role === "employee" ? "My profile" : "Total employees"} value={stats.employees ?? "—"} hint={user.role === "employee" ? "Your employee account" : `${stats.activeEmployees ?? "—"} active in your workspace`} icon="♙" tone="blue" />
        <StatCard label="Departments" value={stats.departments ?? "—"} hint="With active team members" icon="▦" tone="purple" />
        <StatCard label="Present today" value={stats.presentEmployees ?? "—"} hint="Checked in" icon="◷" tone="green" />
        <StatCard label="Absent today" value={stats.absentEmployees ?? "—"} hint="No check-in recorded" icon="−" tone="orange" />
        <StatCard label="Pending leave" value={stats.pendingLeaves ?? "—"} hint="Requests to review" icon="▤" tone="orange" />
        <StatCard label={user.role === "employee" ? "My monthly pay" : "Monthly payroll"} value={money(payrollSummary.netPay ?? stats.payrollTotal)} hint={`${payrollSummary.slips ?? 0} slips · ${payrollSummary.period || "this month"}`} icon="＄" tone="purple" />
      </div>
      <div className="content-grid">
        <section className="card team-card">
          <div className="section-heading"><div><h2>People</h2><p>Your team at a glance</p></div><button className="text-button" onClick={() => onNavigate("employees")}>View all <span>→</span></button></div>
          {recent.length ? <div className="people-list">{recent.map((person) => <div className="person-row" key={person.id}><Avatar name={person.name} color={person.avatarColor} /><div className="person-main"><strong>{person.name}</strong><span>{person.title || person.department?.name || "Team member"}</span></div><span className="person-dept">{person.department?.name || "—"}</span><span className="person-arrow">↗</span></div>)}</div> : <EmptyState title="Your team is ready" copy="Employee profiles will appear here once they join your workspace." />}
        </section>
        <section className="card activity-card">
          <div className="section-heading"><div><h2>Attendance</h2><p>Daily check-ins · last 7 days</p></div><button className="text-button" onClick={() => onNavigate("attendance")}>Details <span>→</span></button></div>
          <div className="chart-legend"><span><i /> Team present</span><strong>{averageAttendance}% <small>daily average</small></strong></div>
          <div className="chart-container attendance-chart"><Suspense fallback={<div className="chart-loading">Loading chart…</div>}><DashboardChart kind="attendance" attendanceTrend={attendanceTrend} /></Suspense></div>
          <div className="chart-foot"><span>0%</span><span>100% · absent = no check-in</span></div>
        </section>
      </div>
      <div className="content-grid bottom-grid">
        <section className="card">
          <div className="section-heading"><div><h2>Leave requests</h2><p>Latest requests from your team</p></div><button className="text-button" onClick={() => onNavigate("leave")}>View all <span>→</span></button></div>
          {leaves.slice(0, 3).map((leave) => <div className="leave-row" key={leave._id}><Avatar size="small" name={leave.employee?.name || user.name} /><div className="person-main"><strong>{leave.employee?.name || user.name}</strong><span>{leave.type} · {formatDate(leave.startDate, { month: "short", day: "numeric" })}</span></div><Status value={leave.status} /></div>)}
          {!leaves.length && <EmptyState title="All caught up" copy="New leave requests will show up here." />}
        </section>
        <section className="card payroll-card">
          <div className="section-heading"><div><h2>Monthly payroll summary</h2><p>{payrollSummary.period || "Current month"} · {payrollSummary.slips || 0} salary slips</p></div><button className="text-button" onClick={() => onNavigate("payroll")}>History <span>→</span></button></div>
          <div className="payroll-summary"><div><span>Gross pay</span><strong>{money(payrollSummary.grossPay)}</strong></div><div><span>Deductions</span><strong>{money(payrollSummary.deductions)}</strong></div><div><span>Net pay</span><strong>{money(payrollSummary.netPay)}</strong></div></div>
          {!payrollSummary.slips && <EmptyState title="No slips for this month" copy="Monthly salary slips will appear here after HR generates them." />}
        </section>
        <section className="card department-report">
          <div className="section-heading"><div><h2>Employees by department</h2><p>Active employee distribution</p></div><button className="text-button" onClick={() => onNavigate("departments")}>Teams <span>→</span></button></div>
          {departments.length ? <div className="chart-container department-chart"><Suspense fallback={<div className="chart-loading">Loading chart…</div>}><DashboardChart kind="departments" departments={departments} /></Suspense></div> : <EmptyState title="No department data" copy="Assign active employees to departments to see the breakdown." />}
        </section>
      </div>
    </>
  );
}

function EmptyState({ title, copy }) {
  return <div className="empty-state"><span className="empty-icon">✳</span><strong>{title}</strong><p>{copy}</p></div>;
}

function DataPage({ page, user, data, refresh, token }) {
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [departmentFilter, setDepartmentFilter] = useState("all");
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({});
  const [editing, setEditing] = useState(null);
  const [editingDepartment, setEditingDepartment] = useState(null);
  const [expandedDepartment, setExpandedDepartment] = useState(null);
  const [profile, setProfile] = useState(null);
  const [selectedSlip, setSelectedSlip] = useState(null);
  const [attendanceMonth, setAttendanceMonth] = useState(currentMonthValue);
  const [attendanceRecords, setAttendanceRecords] = useState([]);
  const [attendanceReport, setAttendanceReport] = useState(null);
  const [attendanceLoading, setAttendanceLoading] = useState(false);
  const [uploadingDocument, setUploadingDocument] = useState(false);
  const successMessage = message.startsWith("Employee account created.")
    || message === "Employee profile updated."
    || message.startsWith("Department ")
    || message.startsWith("Performance review ")
    || message.startsWith("Document ")
    || message.endsWith("uploaded.")
    || message === "Monthly salary slip generated."
    || message.startsWith("Employee account deleted.");
  const isAdmin = user.role === "admin";
  const isLeader = isAdmin || user.role === "manager";

  const loadAttendance = useCallback(async () => {
    setAttendanceLoading(true);
    setAttendanceRecords([]);
    setAttendanceReport(null);
    try {
      const result = await api(`/hr/attendance?month=${encodeURIComponent(attendanceMonth)}`, token);
      setAttendanceRecords(result.attendance);
      setAttendanceReport(result.report);
    } catch (error) {
      setMessage(error.message);
    } finally {
      setAttendanceLoading(false);
    }
  }, [attendanceMonth, token]);

  useEffect(() => {
    if (page === "attendance") loadAttendance();
  }, [page, loadAttendance]);

  async function submit(event) {
    event.preventDefault();
    setBusy(true);
    setMessage("");
    try {
      const paths = {
        employees: "/hr/employees",
        departments: "/hr/departments",
        leave: "/hr/leaves",
        payroll: "/hr/payroll",
        performance: "/hr/performance",
      };
      const path = editingDepartment
        ? `/hr/departments/${editingDepartment}`
        : editing ? `/hr/${page}/${editing}` : paths[page];
      const result = await api(path, token, {
        method: editing || editingDepartment ? "PATCH" : "POST",
        body: JSON.stringify(form),
      });
      setShowForm(false);
      setForm({});
      setEditing(null);
      setEditingDepartment(null);
      setProfile(null);
      if (result.temporaryPassword) setMessage(`Employee account created. Share this temporary password securely: ${result.temporaryPassword}`);
      else if (page === "employees") setMessage("Employee profile updated.");
      else if (page === "departments") setMessage(`Department ${editingDepartment ? "updated" : "created"}.`);
      else if (page === "payroll") setMessage("Monthly salary slip generated.");
      else if (page === "performance") setMessage("Performance review saved.");
      await refresh();
    } catch (error) {
      setMessage(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function act(path, method = "POST", body) {
    setMessage("");
    try {
      const result = await api(path, token, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (method === "DELETE") setMessage(result.message);
      await refresh();
      if (path.startsWith("/hr/attendance/")) await loadAttendance();
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function openProfile(id) {
    setMessage("");
    try {
      const result = await api(`/hr/employees/${id}`, token);
      setProfile(result.employee);
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function uploadDocument(event, type) {
    const file = event.currentTarget.files?.[0];
    if (!file || !profile) return;
    const input = event.currentTarget;
    const formData = new FormData();
    formData.append("type", type);
    formData.append("file", file);
    setUploadingDocument(true);
    setMessage("");
    try {
      await api(`/hr/employees/${profile.id}/documents`, token, { method: "POST", body: formData });
      const result = await api(`/hr/employees/${profile.id}`, token);
      setProfile(result.employee);
      setMessage(`${type === "resume" ? "Resume" : "ID proof"} uploaded.`);
    } catch (error) {
      setMessage(error.message);
    } finally {
      input.value = "";
      setUploadingDocument(false);
    }
  }

  async function downloadDocument(document) {
    try {
      const response = await axios.get(
        `/api/hr/employees/${profile.id}/documents/${document.id}`,
        { headers: { Authorization: `Bearer ${token}` }, responseType: "blob" },
      );
      const url = URL.createObjectURL(response.data);
      const link = window.document.createElement("a");
      link.href = url;
      link.download = document.originalName;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      let message = error.message || "Document download failed.";
      if (error.response?.data instanceof Blob) {
        const responseText = await error.response.data.text();
        try {
          message = JSON.parse(responseText).message || message;
        } catch {
          if (responseText) message = responseText;
        }
      } else {
        message = error.response?.data?.message || message;
      }
      setMessage(message);
    }
  }

  async function deleteDocument(document) {
    if (!window.confirm(`Delete ${document.originalName}?`)) return;
    try {
      await api(`/hr/employees/${profile.id}/documents/${document.id}`, token, { method: "DELETE" });
      setProfile((current) => ({
        ...current,
        documents: current.documents.filter((item) => item.id !== document.id),
      }));
      setMessage("Document deleted.");
    } catch (error) {
      setMessage(error.message);
    }
  }

  async function downloadSelectedSlip() {
    if (!selectedSlip) return;
    try {
      await downloadSalarySlipPdf(selectedSlip, selectedSlip.employee?.name || user.name);
    } catch (error) {
      setMessage(error.message || "PDF generation failed.");
    }
  }

  async function editEmployee(employee) {
    try {
      const { employee: details } = await api(`/hr/employees/${employee.id}`, token);
      setEditing(details.id);
      setForm({
        name: details.name,
        email: details.email,
        title: details.title || "",
        role: details.role,
        status: details.status || "active",
        department: details.department?._id || details.department?.id || "",
        manager: details.manager?._id || details.manager?.id || "",
        phone: details.phone || "",
        salary: details.salary ?? "",
        startDate: details.startDate ? new Date(details.startDate).toISOString().slice(0, 10) : "",
      });
      setProfile(null);
      setShowForm(true);
    } catch (error) {
      setMessage(error.message);
    }
  }

  function editDepartment(department) {
    setEditingDepartment(department._id);
    setEditing(null);
    setForm({
      name: department.name,
      description: department.description || "",
      manager: department.manager?._id || department.manager?.id || "",
    });
    setShowForm(true);
  }

  async function deleteEmployee(employee) {
    if (!window.confirm(`Permanently delete ${employee.name}'s employee account? Historical records will be retained.`)) return;
    await act(`/hr/employees/${employee.id}`, "DELETE");
    if (profile?.id === employee.id) setProfile(null);
  }

  const employees = data.employees || [];
  const selectedPayrollEmployee = employees.find((person) => person.id === form.employee);
  const monthlyBasicSalary = selectedPayrollEmployee?.annualSalary
    ? Math.round((selectedPayrollEmployee.annualSalary / 12) * 100) / 100
    : null;
  const filtered = employees.filter((person) => {
    const matchesSearch = `${person.name} ${person.email} ${person.title} ${person.department?.name} ${person.employeeId}`.toLowerCase().includes(search.toLowerCase());
    const matchesStatus = statusFilter === "all" || (person.status || "active") === statusFilter;
    const matchesDepartment = departmentFilter === "all" || person.department?.id === departmentFilter || person.department?._id === departmentFilter;
    return matchesSearch && matchesStatus && matchesDepartment;
  });
  const headings = {
    employees: ["Employee", "Designation", "Department", "Email", "Status", "Start date", "Actions"],
    attendance: ["Employee", "Date", "Check in", "Check out", "Status"],
    leave: ["Employee", "Type", "Dates", "Days", "Reason", "Status"],
    payroll: ["Employee", "Pay period", "Basic salary", "Allowances", "Deductions", "Net pay", "Status", "Actions"],
    departments: ["Department", "Description", "Team size", "Manager"],
    performance: ["Employee", "Quarter", "Rating", "Strengths", "Areas for growth", "Goals", "Reviewer"],
  };

  return (
    <section className="page-section">
      <div className="page-heading">
        <div><div className="eyebrow">PEOPLE OPERATIONS</div><h1>{titleByPage[page]}</h1><p>{page === "employees" ? "Get to know the people behind the work." : `Manage your ${titleByPage[page].toLowerCase()} in one place.`}</p></div>
        {((page === "employees" && isAdmin) || (page === "departments" && isAdmin) || page === "leave" || (page === "payroll" && isAdmin) || (page === "performance" && isLeader)) && <button className="button primary" onClick={() => { setEditing(null); setEditingDepartment(null); setForm({}); setShowForm(!showForm); }}>＋ {page === "leave" ? "Request leave" : page === "payroll" ? "Generate salary slip" : page === "performance" ? "Add evaluation" : `Add ${page === "employees" ? "employee" : "department"}`}</button>}
        {page === "attendance" && <div className="attendance-actions"><button className="button secondary" disabled={attendanceLoading || Boolean(attendanceReport?.todayAttendance?.checkIn)} onClick={() => act("/hr/attendance/check-in")}>{attendanceReport?.todayAttendance?.checkIn ? "Checked in" : "Check in"}</button><button className="button primary" disabled={attendanceLoading || !attendanceReport?.todayAttendance?.checkIn || Boolean(attendanceReport?.todayAttendance?.checkOut)} onClick={() => act("/hr/attendance/check-out")}>{attendanceReport?.todayAttendance?.checkOut ? "Checked out" : "Check out"}</button></div>}
      </div>
      {message && <div className={`${successMessage ? "success-box" : "error-box"} inline-error`}>{message}</div>}
      {showForm && <form className="card form-card" onSubmit={submit}>
        {page === "employees" && <><label>Full name<input required value={form.name || ""} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label><label>Work email<input type="email" required value={form.email || ""} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label><label>Designation<input required value={form.title || ""} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label><label>Role<select value={form.role || "employee"} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="employee">Employee</option><option value="manager">Manager</option><option value="admin">Admin / HR</option></select></label><label>Department<select value={form.department || ""} onChange={(e) => setForm({ ...form, department: e.target.value })}><option value="">Unassigned</option>{(data.departments || []).map((department) => <option value={department._id} key={department._id}>{department.name}</option>)}</select></label><label>Manager<select value={form.manager || ""} onChange={(e) => setForm({ ...form, manager: e.target.value })}><option value="">Unassigned</option>{employees.filter((person) => person.role === "manager" && person.id !== editing).map((manager) => <option value={manager.id} key={manager.id}>{manager.name}</option>)}</select></label><label>Phone<input value={form.phone || ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label><label>Start date<input type="date" value={form.startDate || ""} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label><label>Annual salary<input type="number" min="0" value={form.salary || ""} onChange={(e) => setForm({ ...form, salary: e.target.value })} /></label>{editing && <label>Employment status<select value={form.status || "active"} onChange={(e) => setForm({ ...form, status: e.target.value })}><option value="active">Active</option><option value="inactive">Inactive</option></select></label>}</>}
        {page === "departments" && <><label>Department name<input required value={form.name || ""} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label><label>Description<input value={form.description || ""} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label><label>Department manager<select value={form.manager || ""} onChange={(e) => setForm({ ...form, manager: e.target.value })}><option value="">Unassigned</option>{employees.filter((person) => person.role === "manager" && (person.status === "active" || person.id === form.manager)).map((manager) => <option value={manager.id} key={manager.id}>{manager.name}{manager.status === "inactive" ? " (inactive, current assignment)" : ""}</option>)}</select></label></>}
        {page === "leave" && <><label>Leave type<select required value={form.type || ""} onChange={(e) => setForm({ ...form, type: e.target.value })}><option value="">Select type</option>{["Casual", "Sick", "Earned"].map((type) => <option key={type}>{type}</option>)}</select></label><label>From<input type="date" required value={form.startDate || ""} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></label><label>To<input type="date" required value={form.endDate || ""} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></label><label>Reason<input maxLength="500" required value={form.reason || ""} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></label></>}
        {page === "payroll" && <><label>Employee<select required value={form.employee || ""} onChange={(e) => setForm({ ...form, employee: e.target.value })}><option value="">Select employee</option>{employees.map((person) => <option value={person.id} key={person.id}>{person.name} · {person.annualSalary ? `${money(person.annualSalary)} / year` : "Annual salary not set"}</option>)}</select></label><label>Pay period<input type="month" required value={form.period || ""} onChange={(e) => setForm({ ...form, period: e.target.value })} /></label><div className="payroll-basic-preview"><span>Monthly basic salary</span><strong>{monthlyBasicSalary === null ? (selectedPayrollEmployee ? "Set annual salary first" : "Select an employee") : money(monthlyBasicSalary)}</strong><small>Calculated from annual salary ÷ 12</small></div><label>Monthly allowances<input type="number" min="0" step="0.01" value={form.allowances || ""} onChange={(e) => setForm({ ...form, allowances: e.target.value })} /></label><label>Monthly deductions<input type="number" min="0" step="0.01" value={form.deductions || ""} onChange={(e) => setForm({ ...form, deductions: e.target.value })} /></label></>}
        {page === "performance" && isLeader && <><label>Employee<select required value={form.employee || ""} onChange={(e) => setForm({ ...form, employee: e.target.value })}><option value="">Select employee</option>{employees.filter((person) => person.id !== user.id).map((person) => <option value={person.id} key={person.id}>{person.name}</option>)}</select></label><label>Review quarter<input required pattern="\d{4}-Q[1-4]" placeholder="2026-Q1" value={form.period || ""} onChange={(e) => setForm({ ...form, period: e.target.value.toUpperCase() })} /></label><label>Rating<select required value={form.rating || "3"} onChange={(e) => setForm({ ...form, rating: e.target.value })}>{[5, 4, 3, 2, 1].map((rating) => <option key={rating} value={rating}>{rating} / 5</option>)}</select></label><label>Strengths<textarea required maxLength="2000" value={form.strengths || ""} onChange={(e) => setForm({ ...form, strengths: e.target.value })} /></label><label>Areas for growth<textarea required maxLength="2000" value={form.improvementAreas || ""} onChange={(e) => setForm({ ...form, improvementAreas: e.target.value })} /></label><label>Goals<textarea maxLength="2000" value={form.goals || ""} onChange={(e) => setForm({ ...form, goals: e.target.value })} /></label></>}
        <div className="form-actions"><button type="button" className="button secondary" onClick={() => { setShowForm(false); setEditing(null); setEditingDepartment(null); }}>Cancel</button><button className="button primary" disabled={busy}>{busy ? "Saving…" : editing || editingDepartment ? "Save changes" : "Save"}</button></div>
      </form>}
      <div className="card table-card">
        <div className="table-toolbar"><div><strong>{page === "employees" ? `${filtered.length} of ${employees.length} people` : page === "departments" ? `${(data.departments || []).length} departments` : page === "attendance" ? `${attendanceRecords.length} entries` : `${(data[page] || []).length} records`}</strong><span> · Updated just now</span></div>{page === "employees" && <div className="employee-filters"><div className="search-box"><span>⌕</span><input placeholder="Search people…" value={search} onChange={(e) => setSearch(e.target.value)} /></div><select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="all">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option></select><select aria-label="Filter by department" value={departmentFilter} onChange={(e) => setDepartmentFilter(e.target.value)}><option value="all">All departments</option>{(data.departments || []).map((department) => <option key={department._id} value={department._id}>{department.name}</option>)}</select>{isLeader && <button className="button secondary" onClick={() => downloadEmployeeExcel(filtered)}>Export Excel</button>}</div>}</div>
        {page === "employees" && <div className="table-scroll"><table><thead><tr>{headings[page].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead><tbody>
          {filtered.map((person) => <tr key={person.id}><td><div className="table-person"><Avatar size="small" name={person.name} color={person.avatarColor} /><div><strong>{person.name}</strong><small>{person.employeeId || "—"}</small></div></div></td><td><span className="role-tag">{person.title || person.role}</span></td><td>{person.department?.name || "—"}</td><td>{person.email}</td><td><Status value={person.status || "active"} /></td><td>{formatDate(person.startDate)}</td><td><div className="row-actions"><button className="approve-button" onClick={() => openProfile(person.id)}>View</button>{isAdmin && <><button className="text-button" onClick={() => editEmployee(person)}>Edit</button><button className="reject-button" onClick={() => deleteEmployee(person)}>Delete</button></>}</div></td></tr>)}
        </tbody></table>{!filtered.length && <EmptyState title="No people found" copy="Try a different search or add your first employee." />}</div>}
        {page === "attendance" && <><div className="attendance-report"><label className="month-picker">Monthly report<input type="month" value={attendanceMonth} onChange={(event) => setAttendanceMonth(event.target.value)} /></label><div className="attendance-metrics"><article><span>Recorded days</span><strong>{attendanceReport?.totalRecords ?? "—"}</strong></article><article><span>Present</span><strong>{attendanceReport?.presentDays ?? "—"}</strong></article><article><span>Late</span><strong>{attendanceReport?.lateDays ?? "—"}</strong></article><article><span>Absent</span><strong>{attendanceReport?.absentDays ?? "—"}</strong></article><article><span>Total working hours</span><strong>{attendanceReport ? formatWorkingHours(attendanceReport.workingHours) : "—"}</strong></article><article><span>Average / completed day</span><strong>{attendanceReport ? formatWorkingHours(attendanceReport.averageHours) : "—"}</strong></article></div></div><div className="table-scroll"><table><thead><tr>{headings[page].map((heading) => <th key={heading}>{heading}</th>)}<th>Working hours</th></tr></thead><tbody>{attendanceRecords.map((record) => <tr key={record._id}><td>{record.employee?.name || user.name}</td><td>{formatDate(record.date)}</td><td>{record.checkIn ? new Date(record.checkIn).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</td><td>{record.checkOut ? new Date(record.checkOut).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—"}</td><td><Status value={record.status} /></td><td>{record.checkOut ? formatWorkingHours(record.workingHours) : "In progress"}</td></tr>)}</tbody></table>{attendanceLoading ? <div className="report-loading">Loading attendance report…</div> : !attendanceRecords.length && <EmptyState title="No attendance records this month" copy="Check in to start your attendance history." />}</div></>}
        {page === "leave" && <><section className="leave-balances"><div className="leave-balance-heading"><div><h2>Leave balance</h2><p>Annual allowance · {data.leaveBalance?.year ?? new Date().getFullYear()} · weekdays</p></div></div><div className="leave-balance-grid">{(data.leaveBalance?.balances || []).map((balance) => <article className="leave-balance-card" key={balance.type}><div><strong>{balance.type}</strong><span>{balance.allowance} days / year</span></div><b>{balance.remaining}<small> available</small></b><p>{balance.approved} approved · {balance.pending} pending</p></article>)}</div></section><div className="table-scroll"><table><thead><tr>{headings[page].map((heading) => <th key={heading}>{heading}</th>)}{isLeader && <th>Action</th>}</tr></thead><tbody>{(data.leaves || []).map((leave) => <tr key={leave._id}><td>{leave.employee?.name || user.name}</td><td>{leave.type}</td><td>{formatDate(leave.startDate)} – {formatDate(leave.endDate)}</td><td>{leave.days} {leave.days === 1 ? "day" : "days"}</td><td className="reason-cell">{leave.reason}</td><td><Status value={leave.status} /></td>{isLeader && <td>{leave.status === "pending" && <div className="row-actions"><button className="approve-button" onClick={() => act(`/hr/leaves/${leave._id}`, "PATCH", { status: "approved" })}>Approve</button><button className="reject-button" onClick={() => act(`/hr/leaves/${leave._id}`, "PATCH", { status: "rejected" })}>Decline</button></div>}</td>}</tr>)}</tbody></table>{!data.leaves?.length && <EmptyState title="No leave requests" copy="Leave requests will appear here." />}</div></>}
        {page === "payroll" && <div className="table-scroll"><table><thead><tr>{headings[page].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead><tbody>{(data.payroll || []).map((item) => <tr key={item._id}><td>{item.employee?.name || user.name}</td><td>{item.period}</td><td>{money(item.basicSalary)}</td><td>{money(item.allowances)}</td><td>{money(item.deductions)}</td><td><strong>{money(item.netPay)}</strong></td><td><Status value={item.status} /></td><td><div className="row-actions"><button className="approve-button" onClick={() => setSelectedSlip(item)}>View slip</button>{isAdmin && item.status === "pending" && <button className="text-button" onClick={() => act(`/hr/payroll/${item._id}/pay`, "PATCH")}>Mark paid</button>}</div></td></tr>)}</tbody></table>{!data.payroll?.length && <EmptyState title="No payroll records" copy="Salary slips will appear here after HR generates them." />}</div>}
        {page === "performance" && <div className="table-scroll"><table><thead><tr>{headings[page].map((heading) => <th key={heading}>{heading}</th>)}</tr></thead><tbody>{(data.performance || []).map((review) => <tr key={review._id}><td>{review.employee?.user?.name || user.name}</td><td>{review.period}</td><td><strong>{review.rating} / 5</strong></td><td className="review-text">{review.strengths}</td><td className="review-text">{review.improvementAreas}</td><td className="review-text">{review.goals || "—"}</td><td>{review.reviewer?.name || "—"}</td></tr>)}</tbody></table>{!data.performance?.length && <EmptyState title="No performance reviews yet" copy={user.role === "employee" ? "Published reviews will appear here." : "Create a quarterly evaluation to get started."} />}</div>}
        {page === "departments" && <div className="department-grid">{(data.departments || []).map((department) => {
          const members = employees.filter((person) => (person.department?._id || person.department?.id) === department._id);
          const expanded = expandedDepartment === department._id;
          return <article className="department-card" key={department._id}><div className="department-card-top"><div className="department-icon">▦</div>{isAdmin && <button className="text-button" onClick={() => editDepartment(department)}>Edit</button>}</div><strong>{department.name}</strong><p>{department.description || "No description yet."}</p><div className="department-meta"><span>{department.manager?.name ? `Manager: ${department.manager.name}` : "Manager not assigned"}</span><span>{members.length} {members.length === 1 ? "employee" : "employees"}</span></div><button className="department-team-toggle" onClick={() => setExpandedDepartment(expanded ? null : department._id)}>{expanded ? "Hide employees" : "View employees"} <span>{expanded ? "↑" : "↓"}</span></button>{expanded && <div className="department-team">{members.length ? members.map((person) => <div className="department-member" key={person.id}><Avatar size="small" name={person.name} color={person.avatarColor} /><div><strong>{person.name}</strong><span>{person.title || person.role}</span></div><Status value={person.status || "active"} /></div>) : <div className="department-empty">No employees in this department.</div>}</div>}</article>;
        })}{!data.departments?.length && <EmptyState title="Build your teams" copy="Add departments to organize your people." />}</div>}
      </div>
      {page === "employees" && !isAdmin && <p className="permission-note">{user.role === "employee" ? "You can view your own employee profile." : "You can view profiles for direct reports and departments you manage."}</p>}
      {profile && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setProfile(null); }}><section className="profile-modal card" role="dialog" aria-modal="true" aria-labelledby="profile-title"><button className="modal-close" aria-label="Close profile" onClick={() => setProfile(null)}>×</button><div className="profile-header"><Avatar name={profile.name} color={profile.avatarColor} /><div><h2 id="profile-title">{profile.name}</h2><p>{profile.title} · {profile.department?.name || "Unassigned"}</p></div><Status value={profile.status} /></div><div className="profile-details"><div><span>Employee ID</span><strong>{profile.employeeId || "—"}</strong></div><div><span>Email</span><strong>{profile.email}</strong></div><div><span>Phone</span><strong>{profile.phone || "—"}</strong></div><div><span>Role</span><strong>{profile.role}</strong></div><div><span>Department</span><strong>{profile.department?.name || "Unassigned"}</strong></div><div><span>Manager</span><strong>{profile.manager?.name || "—"}</strong></div><div><span>Start date</span><strong>{formatDate(profile.startDate)}</strong></div>{isAdmin && <div><span>Annual salary</span><strong>{money(profile.salary)}</strong></div>}</div>{(isAdmin || profile.id === user.id) && <section className="profile-documents"><div className="section-heading"><div><h3>Private documents</h3><p>PDF, JPG, JPEG, or PNG · up to 5 MB</p></div></div>{profile.documents?.length ? profile.documents.map((document) => <div className="document-row" key={document.id}><div><strong>{document.type === "resume" ? "Resume" : "ID proof"}</strong><span>{document.originalName} · {formatDate(document.createdAt)}</span></div><button className="text-button" onClick={() => downloadDocument(document)}>Download</button><button className="reject-button" onClick={() => deleteDocument(document)}>Delete</button></div>) : <p className="document-empty">No documents uploaded.</p>}<div className="document-upload-controls"><label>Upload resume<input type="file" accept=".pdf,.jpg,.jpeg,.png" disabled={uploadingDocument} onChange={(event) => uploadDocument(event, "resume")} /></label><label>Upload ID proof<input type="file" accept=".pdf,.jpg,.jpeg,.png" disabled={uploadingDocument} onChange={(event) => uploadDocument(event, "id-proof")} /></label></div></section>}<div className="form-actions"><button className="button secondary" onClick={() => setProfile(null)}>Close</button>{isAdmin && <button className="button primary" onClick={() => editEmployee(profile)}>Edit profile</button>}</div></section></div>}
      {selectedSlip && <div className="modal-backdrop salary-slip-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedSlip(null); }}><section className="salary-slip card" role="dialog" aria-modal="true" aria-labelledby="slip-title"><button className="modal-close" aria-label="Close salary slip" onClick={() => setSelectedSlip(null)}>×</button><div className="salary-slip-brand"><span className="brand-mark">p.</span><span>people<strong>desk</strong></span></div><div className="salary-slip-heading"><div><div className="eyebrow">MONTHLY PAY STATEMENT</div><h2 id="slip-title">Salary slip · {selectedSlip.period}</h2><p>{selectedSlip.employee?.name || user.name}</p></div><Status value={selectedSlip.status} /></div><div className="salary-slip-lines"><div><span>Basic salary</span><strong>{money(selectedSlip.basicSalary)}</strong></div><div><span>Allowances</span><strong>{money(selectedSlip.allowances)}</strong></div><div className="salary-slip-subtotal"><span>Gross pay</span><strong>{money(selectedSlip.grossPay)}</strong></div><div><span>Deductions</span><strong>− {money(selectedSlip.deductions)}</strong></div><div className="salary-slip-net"><span>Net pay</span><strong>{money(selectedSlip.netPay)}</strong></div></div><div className="salary-slip-foot">Generated for period {selectedSlip.period}{selectedSlip.paidAt ? ` · Paid ${formatDate(selectedSlip.paidAt)}` : " · Payment pending"}</div><div className="form-actions"><button className="button secondary" onClick={() => setSelectedSlip(null)}>Close</button><button className="button secondary" onClick={() => window.print()}>Print</button><button className="button primary" onClick={downloadSelectedSlip}>Download PDF</button></div></section></div>}
    </section>
  );
}

function AppWorkspace() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const routePage = pathname === "/" ? "overview" : pathname.slice(1);
  const page = navItems.some((item) => item.id === routePage) ? routePage : "overview";
  const [token, setToken] = useState(() => localStorage.getItem("people-token"));
  const [user, setUser] = useState(null);
  const [stats, setStats] = useState({});
  const [data, setData] = useState({
    employees: [],
    departments: [],
    attendance: [],
    leaves: [],
    leaveBalance: null,
    payroll: [],
    performance: [],
  });
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState("");

  const logout = useCallback(() => {
    localStorage.removeItem("people-token");
    setToken(null);
    setUser(null);
    setNotifications([]);
    setUnreadCount(0);
    setNotificationOpen(false);
    navigate("/", { replace: true });
  }, [navigate]);

  const navigateToPage = useCallback((nextPage) => {
    navigate(nextPage === "overview" ? "/" : `/${nextPage}`);
  }, [navigate]);

  useEffect(() => {
    const validRoute = navItems.some((item) => pathname === (item.id === "overview" ? "/" : `/${item.id}`));
    if (!validRoute) navigate("/", { replace: true });
    else if (user?.role === "employee" && pathname === "/departments") navigate("/", { replace: true });
  }, [navigate, pathname, user]);

  const refresh = useCallback(async () => {
    if (!token) return;
    setError("");
    try {
      const [dashboard, employees, departments, attendance, leaves, leaveBalance, payroll, performance, notificationResult] = await Promise.all([
        api("/hr/dashboard", token),
        api("/hr/employees", token),
        api("/hr/departments", token),
        api("/hr/attendance", token),
        api("/hr/leaves", token),
        api("/hr/leaves/balance", token),
        api("/hr/payroll", token),
        api("/hr/performance", token),
        api("/hr/notifications", token),
      ]);
      setStats(dashboard);
      setData({
        employees: employees.employees,
        departments: departments.departments,
        attendance: attendance.attendance,
        leaves: leaves.leaves,
        leaveBalance,
        payroll: payroll.payroll,
        performance: performance.reviews,
      });
      setNotifications(notificationResult.notifications);
      setUnreadCount(notificationResult.unreadCount);
    } catch (requestError) {
      if (requestError.message.includes("session") || requestError.message.includes("Sign in")) logout();
      else setError(requestError.message);
    }
  }, [token, logout]);

  useEffect(() => {
    if (!token) return;
    Promise.all([api("/auth/me", token), refresh()])
      .then(([result]) => setUser(result.user))
      .catch(() => logout())
      .finally(() => setLoading(false));
  }, [token, refresh, logout]);

  useEffect(() => {
    if (!token) return undefined;
    let active = true;
    let socket;
    import("socket.io-client")
      .then(({ io }) => {
        if (!active) return;
        socket = io({ auth: { token } });
        socket.on("notification", (notification) => {
          setNotifications((current) => [
            notification,
            ...current.filter((item) => item._id !== notification._id),
          ].slice(0, 50));
          setUnreadCount((current) => current + 1);
        });
        socket.on("connect_error", () => {
          setError("Live notifications are unavailable. Refresh to check for updates.");
        });
      })
      .catch((error) => {
        if (active) setError(error.message || "Live notifications could not be loaded.");
      });
    return () => {
      active = false;
      socket?.disconnect();
    };
  }, [token]);

  function signIn(nextToken, nextUser) {
    localStorage.setItem("people-token", nextToken);
    setToken(nextToken);
    setUser(nextUser);
    setLoading(true);
    refresh().finally(() => setLoading(false));
  }

  async function toggleNotifications() {
    const opening = !notificationOpen;
    setNotificationOpen(opening);
    if (!opening || !unreadCount) return;
    try {
      await api("/hr/notifications/read-all", token, { method: "PATCH" });
      setNotifications((current) => current.map((notification) => ({ ...notification, read: true })));
      setUnreadCount(0);
    } catch (requestError) {
      setError(requestError.message);
    }
  }

  const visibleNav = useMemo(() => navItems.filter((item) => !(user?.role === "employee" && item.id === "departments")), [user]);
  if (!token) return <Login onLogin={signIn} />;
  if (loading || !user) return <div className="loading-screen"><span className="loader" /> Loading your workspace…</div>;

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">p.</span> people<span>desk</span></div>
        <div className="workspace-select"><div className="workspace-avatar">N</div><div><strong>Northstar Studio</strong><small>Workspace</small></div><span className="chevron">⌄</span></div>
        <div className="nav-label">WORKSPACE</div>
        <nav>{visibleNav.map((item) => <button key={item.id} className={`nav-item ${page === item.id ? "active" : ""}`} onClick={() => navigateToPage(item.id)}><span className="nav-icon">{item.icon}</span>{item.label}{item.id === "leave" && stats.pendingLeaves > 0 && <span className="nav-count">{stats.pendingLeaves}</span>}</button>)}</nav>
        <div className="sidebar-bottom"><div className="help-card"><div className="help-badge">✳</div><strong>Need a hand?</strong><p>Our team is here to help you get set up.</p><button>Visit help center <span>↗</span></button></div><button className="nav-item settings-item"><span className="nav-icon">⚙</span>Settings</button><div className="user-card"><Avatar name={user.name} color={user.avatarColor} /><div className="person-main"><strong>{user.name}</strong><span>{user.role === "admin" ? "Admin / HR" : user.role}</span></div><button aria-label="Sign out" className="logout-button" onClick={logout}>↗</button></div></div>
      </aside>
      <main className="main-content">
        <header className="topbar"><div className="breadcrumbs">Workspace <span>/</span> <strong>{titleByPage[page]}</strong></div><div className="topbar-actions"><div className="global-search"><span>⌕</span><input placeholder="Search anything…" /><kbd>⌘ K</kbd></div><div className="notification-wrap"><button className="icon-button notification" aria-label="Notifications" aria-expanded={notificationOpen} onClick={toggleNotifications}>♧{unreadCount > 0 && <i />}</button>{notificationOpen && <section className="notification-panel" aria-label="Notifications"><div className="notification-heading"><strong>Notifications</strong><span>{unreadCount} unread</span></div>{notifications.length ? notifications.slice(0, 8).map((notification) => <div className={`notification-item ${notification.read ? "" : "unread"}`} key={notification._id}><p>{notification.message}</p><time>{formatDate(notification.createdAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></div>) : <div className="notification-empty">You’re all caught up.</div>}</section>}</div><div className="topbar-divider" /><Avatar name={user.name} color={user.avatarColor} size="small" /></div></header>
        <div className="main-inner">
          {error && <div className="error-box inline-error">{error}<button onClick={refresh}>Retry</button></div>}
          {page === "overview" ? <Overview user={user} stats={stats} employees={data.employees} leaves={data.leaves} payroll={data.payroll} onNavigate={navigateToPage} /> : <DataPage page={page} user={user} data={data} refresh={refresh} token={token} />}
          <footer className="app-footer">Made for people, by people <span>·</span> PeopleDesk HRMS <span className="footer-version">v1.0</span></footer>
        </div>
      </main>
    </div>
  );
}

function App() {
  return (
    <BrowserRouter>
      <AppWorkspace />
    </BrowserRouter>
  );
}

export default App;
