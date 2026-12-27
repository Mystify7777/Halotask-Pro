# 🌟 HaloTaskPro

> **Try it:** open the [live app](https://halotask-pro.vercel.app) and create your own free account (Register: any name, an email address and a password; no email verification). Every account is private and starts empty.

HaloTaskPro is a modern productivity application built for people who want more than a checklist.

It helps users **capture tasks, stay focused, work offline, recover from interruptions, and build consistency over time**. Instead of being another place to dump unfinished intentions, it's designed to actively support execution.

At its heart, HaloTaskPro blends clean task management, smart reminders, resilient sync systems, and a playful Growth Tree that rewards momentum.

> Built to help people finish what they start.

---

## 🔗 Live Links

- **Live App (Vercel):** https://halotask-pro.vercel.app
- **Backend API (Render):** https://halotask-pro.onrender.com
- **Backend API (Railway backup):** https://halotask-pro-production.up.railway.app
- **Repository:** https://github.com/Mystify7777/Halotask-Pro
- **Documentation:** [docs index](docs/HaloTaskPro-Documentation-Index.md)
- **Deployment and CORS:** [Production Build](#production-build), [Environment Variables](#-environment-variables) and [CORS in docs/context.md](docs/context.md#server-lifecycle-cors-and-request-limits-backend)

---

## ✨ Why HaloTaskPro Exists

Most to-do apps are excellent at storing tasks.

Very few are good at helping users *act on them*.

HaloTaskPro was built to close that gap.

It doesn't just ask "What needs to be done?" — it asks:

- **What should be done first?** (Smart prioritization across overdue, due today, upcoming)
- **When should I begin?** (Reminders timed to task duration + your availability)
- **What if I lose internet?** (Offline-first, works everywhere)
- **How do I stay consistent?** (Growth Tree makes progress visible)

---

## 🚀 Core Features

### 📋 Task Management Built for Speed

- Create, edit, complete, and delete tasks instantly
- Priorities, due dates, tags, estimated duration
- Full-text search across all tasks
- Filter by status, tags, priority, or date range
- Sort by urgency, time due, or creation order
- Bulk actions for rapid clearing (mark done, archive, delete multiple)

**Why it matters:** Staring at 23 tasks and choosing where to start is its own task. We help you see what matters first.

---

### 🧠 Smart Sections That Reduce Decision Fatigue

Instead of one overwhelming list, HaloTaskPro surfaces contextual views:

- **Overdue** — What fell through the cracks
- **Due Today** — Your focus list for now
- **Upcoming** — What's coming soon
- **Completed Today** — Visible wins to build momentum
- **Workload** — Estimated hours so you don't over-commit

---

### 🔔 Intelligent Reminder System

Reminders are only useful when they arrive at the *right time*.

HaloTaskPro includes:

- **Due soon alerts** — Get ahead of deadlines
- **Overdue nudges** — Non-intrusive prompts
- **Smart start reminders** — "Begin this task now" based on duration + your calendar
- **Quiet hours** — No alerts while you're focused or sleeping
- **Customizable preferences** — Your rhythm, your rules

---

### 📡 Built for Real Life (Offline First)

Internet disappears. Trains lose signal. Wi-Fi lies.

HaloTaskPro keeps working:

- **IndexedDB cache** — Instant loads, no wait
- **Offline creation** — Tasks sync when reconnected
- **Write queue** — Edits stay safe while offline
- **Auto-reconnect** — Replays queued changes seamlessly
- **Manual sync** — One tap to force a sync retry
- **Pending indicators** — Clear visibility of what's queued

Your productivity should never depend on your router's mood.

---

### 🌳 Growth Tree — The Signature Feature

As tasks are completed, your personal tree grows stronger.

- **Gain XP** from finished work
- **Unlock growth stages** through consistent action
- **Build streaks** that stay visible
- **Visual consequence** — Neglect it, and it wilts

A gentle, persistent reminder that habits grow the same way trees do: slowly, then all at once.

---

### 🔐 Secure Authentication

- Register / Login / Logout flows
- Protected dashboard routes
- Forgot password recovery
- Token-based reset codes (6-digit)
- Single-use reset tokens (stored as hash)
- Rate-limited recovery requests (abuse protection)
- Dual email delivery: SMTP primary + Brevo fallback (password reset and opt-in task reminder emails)

Forgetting a password is human. Suffering to recover shouldn't be.

---

## 🛠 Tech Stack

**Frontend:** React + TypeScript + Vite + Zustand + Axios  
**Backend:** Node.js + Express + TypeScript + MongoDB + Mongoose + JWT  
**Offline:** IndexedDB via `idb`  
**Email:** Nodemailer (SMTP) + Brevo fallback

---

## 🧱 Engineering Highlights

HaloTaskPro was built with real production thinking:

- **Modular React** — Hook-based components with clear boundaries
- **Offline-first sync** — Queue-based recovery that survives network flakiness
- **Secure auth** — Hashed tokens, single-use recovery, rate limiting
- **Responsive design** — Works on phone, tablet, desktop
- **Production-minded** — Strict TypeScript, error handling, CORS that fails closed, CI on every pull request

Built like a product, not a tutorial.

---

## 🚀 Quick Start

### Local Development

**Backend:**

```bash
cd halotasks-server
cp .env.example .env
# Update MONGO_URI and JWT_SECRET in .env
npm install
npm run dev
```

**Frontend:**

```bash
cd halotasks-client
cp .env.example .env
# Keep VITE_API_BASE_URL as http://localhost:5000 for local dev
npm install
npm run dev
```

Frontend runs on `http://localhost:5173`, backend on `http://localhost:5000`.

If `VITE_API_BASE_URL` is unset, `npm run dev` falls back to `http://localhost:5000`. That fallback is for development only; see [Production Build](#production-build).

---

### Production Build

```bash
# Backend
cd halotasks-server && npm run build
# Output: dist/ (compiled JavaScript)

# Frontend (VITE_API_BASE_URL is required, see below)
cd halotasks-client && npm run build
# Output: dist/ (optimized static files)
```

**The frontend build requires `VITE_API_BASE_URL`.** Vite inlines it into the bundle at build time, so a build with the variable missing or invalid fails with an explicit error instead of silently shipping a client that calls `http://localhost:5000`. It must be the public origin of the API: an absolute `http://` or `https://` URL with no path, query string, fragment or credentials (for example `https://your-api.onrender.com`).

- **Vercel:** set it under Project Settings > Environment Variables (Production scope, plus Preview if previews should use an API) *before* the build. It is read at build time, so changing it needs a redeploy.
- **Local production build:** keep it in `halotasks-client/.env` (copy `.env.example`) or export it in the shell, e.g. `VITE_API_BASE_URL=http://localhost:5000 npm run build`. This also applies to `npm run verify`.
- **CI:** `.github/workflows/ci.yml` sets a non-secret placeholder origin for the verify step only so the build can run. Nothing built there is deployed.
- It is a public value, not a secret: never put credentials or tokens in a `VITE_*` variable. The backend's `CLIENT_ORIGIN` must also allow the deployed frontend origin (CORS).

For CORS behaviour see [docs/context.md](docs/context.md#server-lifecycle-cors-and-request-limits-backend); for email configuration see [Email Delivery](docs/context.md#email-delivery-issue-29) and [docs/ops/email-reminder-cron.md](docs/ops/email-reminder-cron.md). The variables are listed under [Environment Variables](#-environment-variables) below.

---

## 🔑 Environment Variables

### Backend (.env)

```env
# Server
PORT=5000

# Database
MONGO_URI=mongodb+srv://user:password@cluster.mongodb.net/halotasks
MONGO_DNS_SERVERS=8.8.8.8,1.1.1.1
# Optional: server-selection timeout per attempt in ms (1000-120000, default 15000)
# MONGO_SERVER_SELECTION_TIMEOUT_MS=15000

# Auth
JWT_SECRET=<generate-with-openssl-rand-base64-32>
# Required in production — if unset, CORS fails closed (rejects all
# cross-origin requests) rather than falling back to something permissive.
# In development, an unset value falls back to the standard local dev ports.
CLIENT_ORIGIN=http://localhost:5173

# Email & Password Reset
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=noreply@yourdomain.com
SMTP_PASS=<16-char-app-password>
BREVO_API_KEY=xkeysib-XXXXXXXX
EMAIL_FROM=noreply@yourdomain.com   # must be a sender verified in Brevo
EMAIL_REMINDER_CRON_SECRET=<32+ random chars>   # enables POST /api/internal/email-reminders/run
RESET_TOKEN_TTL_MINUTES=20

# Local dev only — logs the reset code when no email transport is configured.
# Ignored when NODE_ENV=production, so it can never leak codes in prod.
RESET_CODE_DEMO_MODE=true

# AI task creation (Groq). SERVER-ONLY secret — the browser never sees it and there is no VITE_
# equivalent. Leave unset to disable the feature (POST /api/ai/parse-tasks then answers 503).
GROQ_API_KEY=

# Rate limiting: reverse-proxy hops in front of the server (0 locally, 1 on Render, Railway unverified). See docs/context.md.
TRUST_PROXY_HOPS=0
```

### Frontend (.env)

```env
# Public API origin (http:// or https://, origin only). Optional in development (defaults to
# http://localhost:5000); REQUIRED for production builds, which fail without it.
VITE_API_BASE_URL=http://localhost:5000
```

---

## 📚 Documentation

Start at the **[Documentation Index](docs/HaloTaskPro-Documentation-Index.md)**. It lists every document that exists in `docs/`.

- [docs/context.md](docs/context.md) is the main technical reference. Useful sections:
  [Auth Architecture](docs/context.md#auth-architecture),
  [Task API Contract (Backend)](docs/context.md#task-api-contract-backend),
  [Server Lifecycle, CORS, and Request Limits](docs/context.md#server-lifecycle-cors-and-request-limits-backend),
  [Session Invalidation After Password Reset](docs/context.md#session-invalidation-after-password-reset-issue-27),
  [Rate Limiting](docs/context.md#rate-limiting-issue-23) and
  [Email Delivery](docs/context.md#email-delivery-issue-29)
- [docs/ops/email-reminder-cron.md](docs/ops/email-reminder-cron.md) - the email reminder trigger and its operation
- [docs/ops/](docs/ops/) - operational notes
- [docs/theme-model.md](docs/theme-model.md) - how the theme choices work
- [docs/DEMO_ACCESS.md](docs/DEMO_ACCESS.md) - how visitors try the live app

Older standalone guides (deployment, CORS, API contract, password reset flow, product docs) were removed in May 2026 as outdated; their current replacements are the sections above.

---

## 🗺 Current Status & Roadmap

Each item is in one group. "Delivered" means implemented and covered by automated tests in this repository. It does not mean checked against the live deployment today.

### ✅ Delivered

- Register, sign in, sign out, and changing your password while signed in
- Task CRUD with offline-first sync (local queue, batched sync, conflict handling)
- Search, filters, sorting, bulk actions
- Smart sections (overdue, due today, upcoming, completed today, workload)
- Offline-first architecture with an IndexedDB cache
- Reminder engine with quiet hours and a time zone preference
- Growth Tree progression, stored on the server (the server is the source of truth)
- Insights page, and a landing page with smart entry routing
- Themes: System, Light Monochrome and Dark Monochrome, plus an optional Time-based theme
- AI task creation (optional: needs `GROQ_API_KEY`)

### ⚠️ Implemented, not verified in production

- **Password recovery.** The server implements a single-use 6-digit code, stored hashed, valid for 20 minutes by default, rate limited, with older sessions invalidated after a reset, and tests cover it. Delivery depends on the deployment's SMTP / Brevo configuration, which this README does not confirm for the live app.
- **Opt-in task reminder emails.** Same email configuration dependency.
- **Projects (team mode).** Implemented behind the `PROJECTS_ENABLED` server flag. Whether it is on in production is tracked in Issue #85.
- **Railway backup API.** Listed under Live Links; its proxy setting (`TRUST_PROXY_HOPS`) is marked unverified in [docs/context.md](docs/context.md#rate-limiting-issue-23).

### 🎯 Planned

- Unified Personal and Projects experience (Issue #84)
- OAuth for remote MCP clients (Issue #77)
- Background synchronization of queued changes (Issue #63)
- Growth Tree progression changes (Issues #54, #55, #56)

---

## 📈 What This Project Demonstrates

HaloTaskPro is a full-stack portfolio project showcasing:

- **Full-stack development** — React to database, end-to-end
- **Offline-first architecture** — Complex sync patterns that feel seamless
- **Secure auth flows** — Hashed, single-use, rate-limited password recovery
- **Real UX thinking** — Features designed for actual use, not just feature lists
- **Scalable patterns** — Clean separation of concerns, modular design
- **DevOps readiness** — Multi-environment config, CI verification on every pull request, documented operations

---

## 🔒 Security Notes

- JWT tokens expire after 7 days
- Reset tokens expire after 20 minutes (configurable)
- Reset tokens are hashed before storage (not readable in DB)
- Password reset is single-use (token deleted after use)
- CORS restricted to single origin per environment; fails closed (rejects all
  cross-origin requests) if `CLIENT_ORIGIN` is missing in production
- Request bodies are capped at 1MB (`express.json({ limit: '1mb' })`);
  oversized bodies get a 413, malformed JSON gets a 400
- Rate limiting on forgot-password endpoint
- Neutral error messages prevent email enumeration
- Graceful shutdown on SIGTERM/SIGINT — HTTP server and MongoDB connection
  are closed cleanly before the process exits

---

## 💡 Philosophy

HaloTaskPro exists because:

1. **Most to-do apps solve storage, not execution**
2. **Consistency matters more than perfection**
3. **Offline support is table stakes, not nice-to-have**
4. **Productivity should feel good, not stressful**

It's built with the belief that people rarely lack tasks—they lack clarity on *which* task to do first, and confidence that they can actually finish it.

---

## 👤 Build Notes

This project prioritizes:

- ✅ Production-ready patterns over quick hacks
- ✅ User experience over feature quantity
- ✅ Maintainable code over clever code
- ✅ Real offline support over "works when online"
- ✅ Secure auth over convenience auth

Because building something people actually *use* is harder than building something people might *try*.
