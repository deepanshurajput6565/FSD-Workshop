# PeopleDesk HRMS

A MERN-based Human Resource Management System starter with JWT authentication and role-based access for Admin/HR, Managers, and Employees.

## Features

- Employee self-registration and JWT login (new registrations are always Employees).
- Admin-controlled employee and department creation.
- Employee profile viewing and editing, searchable/filterable directory, department/designation assignment, and active/inactive account status.
- Department creation and editing, active manager assignment, and department-wise employee rosters.
- Check-in/check-out timestamps, daily working-hour calculations, attendance history, and monthly attendance summaries.
- Annual employee salaries converted to monthly basic salary, editable monthly allowances and deductions, generated printable salary slips, and payroll history.
- Downloadable PDF salary slips.
- Role-scoped dashboard reporting for employee/department counts, attendance, pending leave, and monthly gross/net payroll with interactive Chart.js charts.
- Leave requests for Casual, Sick, and Earned leave, with approval tracking and annual weekday balances (12, 10, and 15 days respectively). Pending requests reserve leave days.
- Quarterly employee performance evaluations with ratings, strengths, growth areas, and goals.
- Private resume and ID-proof uploads. Files are limited to PDF/JPG/JPEG/PNG, 5 MB each, and 10 documents per employee; files are accessible only to the employee or Admin/HR.
- Filter-aware employee export as an Excel-compatible `.xls` workbook.
- Admin employee deletion with protection against self-deactivation; historical attendance, leave, and payroll records are retained.
- Role-aware dashboard, employee directory, attendance check-in/out, leave requests and approval, and payroll records.
- Separate `users` and `employees` collections, with employee profile fields isolated from authentication credentials.
- In-app and real-time Socket.IO notifications for leave, payroll, and performance events, with per-user read status.
- Optional SMTP email notifications when leave requests are approved or rejected.
- Password hashing with bcrypt and protected API routes.
- Responsive React interface for desktop and mobile using React Router, Axios, and Bootstrap styles.

## Run locally

1. Install Node.js 20.19+ and MongoDB Community Server (or use a MongoDB Atlas URI).
2. From this folder, install dependencies:

   ```sh
   npm install
   ```

3. Copy `.env.example` to `.env`; set `MONGODB_URI` to your MongoDB Atlas connection string and replace `JWT_SECRET` with a long random value. In Atlas, create a database user and allow your client IP in Network Access. Keep the URI and password private. To enable leave decision emails, also set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, and either `EMAIL_FROM` or SMTP credentials.
4. Start the API and frontend:

   ```sh
   npm run dev
   ```

5. Open `http://localhost:5173`. Create an Employee account to begin. For an Admin/HR account, promote the account's `role` to `admin` in MongoDB; public sign-up intentionally cannot assign privileged roles. Admin-created employees receive a temporary password shown once after creation; share it securely.

The API listens on port `5000`; `GET /api/health` is available for a health check. Set `CLIENT_ORIGIN` when the frontend is hosted on another origin.

Uploaded files are stored outside the static web root in `server/uploads` by default; set `UPLOAD_DIR` to use persistent storage in deployments. Back up this directory along with MongoDB. Socket.IO connections authenticate with the same JWT as the REST API.

## Data model

Authentication credentials, role, and account status are stored in `users`. Job and contact details, department, manager, employee ID, salary, and private document metadata are stored in `employees`. Each employee profile is linked to its user; this initial migration keeps their ObjectIds equal so existing attendance, leave, payroll, department-manager, and manager references continue to resolve. Attendance, leave, payroll, performance reviews, and department records reference employee profiles. Notifications reference the recipient user.

On startup, the server idempotently copies legacy profile fields from existing user documents into employee profiles, then removes those profile fields from users. Back up the database before upgrading an existing deployment. The migration completes before the API begins listening.

## API outline

- `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`
- The assignment's root-level protected routes are supported: `GET/POST /api/employees`, `PUT/DELETE /api/employees/:id`, `GET/POST /api/departments`, `POST /api/attendance/checkin`, `POST /api/attendance/checkout`, `POST /api/leaves`, `PUT /api/leaves/:id/status`, and `GET /api/payroll`.
- The corresponding routes remain available under `/api/hr`; employee updates accept both `PATCH` and `PUT`, leave reviews accept both `PATCH /leaves/:id` and `PUT /leaves/:id/status`, and attendance accepts both hyphenated and unhyphenated check-in/check-out paths.
- Protected routes under `/api/hr` also include `dashboard` and `notifications`.
- `GET /api/hr/attendance?month=YYYY-MM` returns that month's history and a summary of recorded days, statuses, and working hours.
- `GET /api/hr/leaves/balance?year=YYYY` returns the signed-in user's remaining annual leave balance; leave duration counts weekdays only.
- `POST /api/hr/payroll` generates a monthly slip using annual salary ÷ 12 plus allowances minus deductions; each employee can have one slip per month.
- `GET/POST /api/hr/performance` reads or creates quarterly reviews; `PATCH /api/hr/performance/:id` edits a review. Employees can read their own published reviews, managers can review their team, and Admin/HR can review all employees.
- `GET/POST /api/hr/employees/:id/documents` lists or uploads private employee documents; `GET/DELETE /api/hr/employees/:id/documents/:documentId` downloads or removes one. Only the employee and Admin/HR can access these files.
- Admin-only employee create/update/delete, department create/update, and payroll writes. Departments can be assigned an active Manager account; managers can view department rosters and profiles, attendance, leave, and payroll records for departments they manage, as well as direct reports. Employees can view only their own profile and only access their own leave, attendance, and payroll data. Inactive employee accounts cannot sign in or use existing sessions.
