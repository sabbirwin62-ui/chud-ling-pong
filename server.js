require("dotenv").config();
const express = require("express");
const session = require("express-session");
const PgSession = require("connect-pg-simple")(session);
const { Pool } = require("pg");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const required = ["DATABASE_URL", "SESSION_SECRET", "ADMIN_EMAIL", "ADMIN_PASSWORD"];
for (const key of required) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}
if (process.env.SESSION_SECRET.length < 32) {
  console.error("SESSION_SECRET must be at least 32 characters.");
  process.exit(1);
}

const app = express();
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : undefined
});
const PORT = Number(process.env.PORT || 3000);

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "20kb" }));
app.use(express.urlencoded({ extended: false, limit: "20kb" }));
app.use(session({
  store: new PgSession({ pool, tableName: "user_sessions", createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  name: "clp.sid",
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    maxAge: 1000 * 60 * 60 * 24 * 7
  }
}));
app.use(express.static(path.join(__dirname, "public")));
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false });
const payoutLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false });

function asyncRoute(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
}
function requireAuth(req, res, next) {
  if (!req.session.user) return res.status(401).json({ error: "প্রথমে লগইন করুন।" });
  next();
}
function requireAdmin(req, res, next) {
  if (!req.session.user || req.session.user.role !== "admin") return res.status(403).json({ error: "শুধু অ্যাডমিনের জন্য।" });
  next();
}
function cleanUser(row) {
  return { id: row.id, name: row.name, email: row.email, role: row.role, referralCode: row.referral_code };
}
async function balanceFor(userId, client = pool) {
  const q = await client.query("SELECT COALESCE(SUM(amount_paisa),0)::bigint AS balance FROM ledger WHERE user_id=$1", [userId]);
  return Number(q.rows[0].balance);
}
async function init() {
  const schema = fs.readFileSync(path.join(__dirname, "db/schema.sql"), "utf8");
  await pool.query(schema);
  const hash = await bcrypt.hash(process.env.ADMIN_PASSWORD, 12);
  await pool.query(
    `INSERT INTO users(name,email,password_hash,role,referral_code)
     VALUES($1,lower($2),$3,'admin',$4)
     ON CONFLICT(email) DO NOTHING`,
    [process.env.ADMIN_NAME || "Site Admin", process.env.ADMIN_EMAIL, hash, "ADMIN" + crypto.randomBytes(3).toString("hex").toUpperCase()]
  );
  const count = await pool.query("SELECT COUNT(*)::int AS n FROM tasks");
  if (count.rows[0].n === 0) {
    await pool.query(
      "INSERT INTO tasks(title,description,reward_paisa) VALUES ($1,$2,$3),($4,$5,$6)",
      ["নির্দেশিকা পড়ুন", "প্ল্যাটফর্মের নিয়ম ও নিরাপত্তা নির্দেশিকা পড়ুন।", 300,
       "প্রোফাইল তথ্য পূরণ করুন", "আপনার প্রোফাইলের প্রয়োজনীয় তথ্য পূরণ করুন।", 500]
    );
  }
  console.log("Database ready.");
}

app.get("/api/health", (req, res) => res.json({ ok: true, service: "Chud Ling Pong" }));

app.post("/api/register", authLimiter, asyncRoute(async (req, res) => {
  const name = String(req.body.name || "").trim();
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const referral = String(req.body.referral || "").trim();
  if (name.length < 2 || name.length > 100) return res.status(400).json({ error: "নাম ২-১০০ অক্ষরের হতে হবে।" });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: "সঠিক ইমেইল দিন।" });
  if (password.length < 10) return res.status(400).json({ error: "পাসওয়ার্ড কমপক্ষে ১০ অক্ষরের দিন।" });
  const passwordHash = await bcrypt.hash(password, 12);
  const code = "CLP" + crypto.randomBytes(5).toString("hex").toUpperCase();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    let referrerId = null;
    if (referral) {
      const r = await client.query("SELECT id FROM users WHERE referral_code=$1 AND role='user'", [referral]);
      if (!r.rowCount) throw Object.assign(new Error("রেফারেল কোডটি সঠিক নয়।"), { status: 400 });
      referrerId = r.rows[0].id;
    }
    const result = await client.query(
      "INSERT INTO users(name,email,password_hash,referral_code,referred_by) VALUES($1,$2,$3,$4,$5) RETURNING *",
      [name, email, passwordHash, code, referrerId]
    );
    await client.query("COMMIT");
    req.session.user = cleanUser(result.rows[0]);
    res.status(201).json({ user: req.session.user });
  } catch (e) {
    await client.query("ROLLBACK");
    if (e.code === "23505") return res.status(409).json({ error: "এই ইমেইলে অ্যাকাউন্ট আছে।" });
    throw e;
  } finally { client.release(); }
}));

app.post("/api/login", authLimiter, asyncRoute(async (req, res) => {
  const email = String(req.body.email || "").trim().toLowerCase();
  const password = String(req.body.password || "");
  const result = await pool.query("SELECT * FROM users WHERE email=$1", [email]);
  if (!result.rowCount || !(await bcrypt.compare(password, result.rows[0].password_hash))) {
    return res.status(401).json({ error: "ইমেইল বা পাসওয়ার্ড সঠিক নয়।" });
  }
  req.session.user = cleanUser(result.rows[0]);
  res.json({ user: req.session.user });
}));
app.post("/api/logout", requireAuth, (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get("/api/me", requireAuth, asyncRoute(async (req, res) => {
  const userId = req.session.user.id;
  const [balance, claims, ledger, withdrawals] = await Promise.all([
    balanceFor(userId),
    pool.query("SELECT COUNT(*)::int AS n FROM task_claims WHERE user_id=$1", [userId]),
    pool.query("SELECT id,amount_paisa,kind,note,created_at FROM ledger WHERE user_id=$1 ORDER BY id DESC LIMIT 30", [userId]),
    pool.query("SELECT id,amount_paisa,method,status,created_at FROM withdrawals WHERE user_id=$1 ORDER BY id DESC LIMIT 20", [userId])
  ]);
  res.json({ user: req.session.user, balancePaisa: balance, completedTasks: claims.rows[0].n, ledger: ledger.rows, withdrawals: withdrawals.rows });
}));
app.get("/api/tasks", asyncRoute(async (req, res) => {
  const result = await pool.query("SELECT id,title,description,reward_paisa FROM tasks WHERE active=true ORDER BY id");
  res.json({ tasks: result.rows });
}));
app.post("/api/tasks/:id/claim", requireAuth, asyncRoute(async (req, res) => {
  const taskId = Number(req.params.id);
  if (!Number.isSafeInteger(taskId) || taskId <= 0) return res.status(400).json({ error: "ভুল টাস্ক আইডি।" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const task = await client.query("SELECT * FROM tasks WHERE id=$1 AND active=true FOR UPDATE", [taskId]);
    if (!task.rowCount) throw Object.assign(new Error("টাস্কটি পাওয়া যায়নি।"), { status: 404 });
    const exists = await client.query("SELECT id FROM task_claims WHERE user_id=$1 AND task_id=$2", [req.session.user.id, taskId]);
    if (exists.rowCount) throw Object.assign(new Error("এই টাস্কটি আগে সম্পন্ন করেছেন।"), { status: 409 });
    const claim = await client.query(
      "INSERT INTO task_claims(user_id,task_id,reward_paisa) VALUES($1,$2,$3) RETURNING id",
      [req.session.user.id, taskId, task.rows[0].reward_paisa]
    );
    await client.query(
      "INSERT INTO ledger(user_id,amount_paisa,kind,reference_id,note) VALUES($1,$2,'task_reward',$3,$4)",
      [req.session.user.id, task.rows[0].reward_paisa, claim.rows[0].id, "Task: " + task.rows[0].title]
    );
    await client.query("COMMIT");
    res.json({ ok: true, message: "টাস্ক সম্পন্ন হয়েছে।" });
  } catch (e) {
    await client.query("ROLLBACK"); throw e;
  } finally { client.release(); }
}));

app.post("/api/withdrawals", requireAuth, payoutLimiter, asyncRoute(async (req, res) => {
  if (process.env.PAYOUTS_ENABLED !== "true") return res.status(503).json({ error: "পেমেন্ট ব্যবস্থা এখনো চালু হয়নি।" });
  const amount = Number(req.body.amount);
  const method = String(req.body.method || "");
  const account = String(req.body.accountNumber || "").trim();
  if (!Number.isSafeInteger(amount) || amount < 100) return res.status(400).json({ error: "ন্যূনতম উত্তোলন ১০০ টাকা।" });
  if (!["bkash", "nagad"].includes(method)) return res.status(400).json({ error: "পেমেন্ট মাধ্যম সঠিক নয়।" });
  if (!/^01[3-9]\d{8}$/.test(account)) return res.status(400).json({ error: "সঠিক ১১ সংখ্যার বাংলাদেশি নম্বর দিন।" });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const balance = await balanceFor(req.session.user.id, client);
    const pending = await client.query("SELECT COALESCE(SUM(amount_paisa),0)::bigint AS n FROM withdrawals WHERE user_id=$1 AND status IN ('pending','approved')", [req.session.user.id]);
    if (balance - Number(pending.rows[0].n) < amount * 100) throw Object.assign(new Error("পর্যাপ্ত উত্তোলনযোগ্য ব্যালেন্স নেই।"), { status: 400 });
    const result = await client.query(
      "INSERT INTO withdrawals(user_id,amount_paisa,method,account_number) VALUES($1,$2,$3,$4) RETURNING id,status",
      [req.session.user.id, amount * 100, method, account]
    );
    await client.query("COMMIT");
    res.status(201).json({ withdrawal: result.rows[0], message: "অনুরোধ জমা হয়েছে; অ্যাডমিন যাচাই করবেন।" });
  } catch (e) { await client.query("ROLLBACK"); throw e; }
  finally { client.release(); }
}));

app.get("/api/admin/overview", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const [users, pending, tasks] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS n FROM users WHERE role='user'"),
    pool.query("SELECT COUNT(*)::int AS n FROM withdrawals WHERE status='pending'"),
    pool.query("SELECT id,title,description,reward_paisa,active FROM tasks ORDER BY id DESC")
  ]);
  res.json({ users: users.rows[0].n, pendingWithdrawals: pending.rows[0].n, tasks: tasks.rows });
}));
app.post("/api/admin/tasks", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const title = String(req.body.title || "").trim();
  const description = String(req.body.description || "").trim();
  const reward = Number(req.body.rewardTaka);
  if (title.length < 2 || title.length > 160 || !Number.isSafeInteger(reward) || reward < 0 || reward > 100000) {
    return res.status(400).json({ error: "টাস্কের নাম বা পুরস্কারের পরিমাণ সঠিক নয়।" });
  }
  const result = await pool.query(
    "INSERT INTO tasks(title,description,reward_paisa) VALUES($1,$2,$3) RETURNING *",
    [title, description, reward * 100]
  );
  res.status(201).json({ task: result.rows[0] });
}));
app.patch("/api/admin/tasks/:id", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const active = Boolean(req.body.active);
  const result = await pool.query("UPDATE tasks SET active=$1 WHERE id=$2 RETURNING id,active", [active, Number(req.params.id)]);
  if (!result.rowCount) return res.status(404).json({ error: "টাস্ক পাওয়া যায়নি।" });
  res.json({ task: result.rows[0] });
}));
app.get("/api/admin/withdrawals", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const result = await pool.query(
    `SELECT w.id,w.amount_paisa,w.method,w.account_number,w.status,w.created_at,u.name,u.email
     FROM withdrawals w JOIN users u ON u.id=w.user_id ORDER BY w.id DESC LIMIT 100`
  );
  res.json({ withdrawals: result.rows });
}));
app.post("/api/admin/withdrawals/:id/review", requireAuth, requireAdmin, asyncRoute(async (req, res) => {
  const status = String(req.body.status || "");
  const note = String(req.body.note || "").slice(0,250);
  if (!["approved","rejected","paid"].includes(status)) return res.status(400).json({ error: "অবস্থা সঠিক নয়।" });
  const result = await pool.query(
    "UPDATE withdrawals SET status=$1,admin_note=$2,updated_at=NOW() WHERE id=$3 AND status IN ('pending','approved') RETURNING id,status",
    [status,note,Number(req.params.id)]
  );
  if (!result.rowCount) return res.status(409).json({ error: "অনুরোধটি পাওয়া যায়নি বা আগে নিষ্পত্তি হয়েছে।" });
  res.json({ withdrawal: result.rows[0] });
}));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).json({ error: err.status ? err.message : "সার্ভারে সমস্যা হয়েছে।" });
});
init().then(() => app.listen(PORT, () => console.log(`Chud Ling Pong running on port ${PORT}`)))
  .catch(err => { console.error("Startup failed:", err); process.exit(1); });
