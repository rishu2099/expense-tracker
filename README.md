# Expense Tracker

Full-stack personal finance management platform built with **React 19**, **Vite**, **Tailwind CSS v4**, **Node.js**, **Express 5**, and **MongoDB Atlas**, featuring monthly budgets, idempotent recurring expenses, Excel exports, Google Gemini AI spending insights, Cloudinary profile-image storage with transactional asset cleanup, and production deployment on Vercel.

[![Live Demo](https://img.shields.io/badge/Live%20App-expense--tracker--zney.vercel.app-7143e8?style=for-the-badge)](https://expense-tracker-zney.vercel.app)
[![Backend Health](https://img.shields.io/badge/API-Vercel%20Serverless-0f172a?style=for-the-badge)](https://expense-tracker-rho-three-30.vercel.app/health)
[![Node.js](https://img.shields.io/badge/Node.js-22.x-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)](https://nodejs.org/)
[![React](https://img.shields.io/badge/React-19-61dafb?style=for-the-badge&logo=react&logoColor=black)](https://react.dev/)

---

## Live Deployment

- **Frontend (Vercel):** https://expense-tracker-zney.vercel.app
- **Backend API (Vercel Serverless):** https://expense-tracker-rho-three-30.vercel.app
- **Health Endpoint:** https://expense-tracker-rho-three-30.vercel.app/health

---

## Key Features

- **Authentication & Session Security**
  - JWT (`HS256`) registration and login with `bcryptjs` password hashing and per-user `tokenVersion` revocation when changing passwords or email addresses.
  - Strict origin allowlisting (`CLIENT_URL`), security headers, JSON size caps (`100kb`), and endpoint-specific rate limiting.
- **Dashboard & Data Visualization**
  - Interactive financial summary (`Total Balance`, `Total Income`, `Total Expense`), 60-day income breakdown, 30-day expense trends, recent transactions, monthly budget overview, and cached AI insights preview.
- **Income & Expense Management + Excel Exports**
  - Full CRUD for income and expense records with emoji/icon support and explicit delete confirmation modals.
  - In-memory `.xlsx` report downloads (`write-excel-file`) scoped strictly to the authenticated user, with formula-injection sanitization.
- **Monthly Budgets**
  - Overall monthly spending limit and per-category monthly budgets (`UTC` calendar month/year) with warning (`80%`) and exceeded (`100%`) indicators.
- **Recurring Expenses Engine**
  - Supports `daily`, `weekly`, `monthly`, and `yearly` schedules with optional `endDate`, `pause`/`resume`/`edit`/`delete` lifecycle, and generated occurrence history.
  - Synchronizes due occurrences transactionally in MongoDB using distributed lease locks, occurrence unique indexes, and bounded batch generation (`60` occurrences per rule per sync).
- **AI Spending Insights (Google Gemini)**
  - Computes anonymized financial snapshots server-side (savings rate, month-over-month deltas, top categories, spending anomalies) and caches structured insights in MongoDB keyed by SHA-256 data signatures.
  - Primary `gemini-3.8-flash` invocation with conditional fallback to `gemini-3.5-flash-lite` under a bounded timeout budget.
- **Profile Settings, Dark Mode & Cloudinary Storage**
  - Profile customization (display name, currency preference across USD/INR/EUR/GBP/CAD/AUD/JPY/AED, email/password updates, Light/Dark/System appearance).
  - Validated PNG/JPEG uploads (2 MB cap + magic-byte checks) stored on Cloudinary in production (`local` disk fallback in development) with single-use hashed upload claim tokens and transactional outbox cleanup.
- **Accessibility & Responsive UI**
  - Lazy-loaded routes, focus-trapped modals (`useDialogFocusTrap`), reduced-motion support (`usePrefersReducedMotion`), and responsive desktop (`1440px`), tablet (`768px`), and mobile (`375px`) layouts.

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | React 19, Vite 8, Tailwind CSS v4, React Router v7, Axios, Recharts, React Hot Toast, React Icons, Emoji Picker React, Lenis, Moment.js |
| **Backend** | Node.js 22.x, Express 5, Mongoose 9, JSON Web Tokens (`jsonwebtoken`), `bcryptjs`, Multer 2, `write-excel-file`, `cors` |
| **Database** | MongoDB Atlas (replica-set transactions, partial unique indexes) |
| **AI & Media** | Google Gemini (`@google/genai`), Cloudinary SDK v2 |
| **Hosting & CI** | Vercel (separate frontend static SPA and backend serverless function projects + daily Vercel Cron) |
| **Testing** | Node.js native test runner (`node --test`, 77 backend tests), ESLint 10, Playwright verification |

---

## Screenshots

### Landing & Authentication (Desktop & Mobile)

| Desktop (`1440x900`) | Mobile (`375x812`) |
| :---: | :---: |
| ![Landing Desktop](docs/screenshots/landing-desktop.png) | ![Landing Mobile](docs/screenshots/landing-mobile.png) |

### Dashboard Overview

| Desktop (`1440x900`) | Mobile (`375x812`) |
| :---: | :---: |
| ![Dashboard Desktop](docs/screenshots/dashboard-desktop.png) | ![Dashboard Mobile](docs/screenshots/dashboard-mobile.png) |

### Income & Expenses

| Income Overview | Expense Overview |
| :---: | :---: |
| ![Income Desktop](docs/screenshots/income-desktop.png) | ![Expenses Desktop](docs/screenshots/expenses-desktop.png) |

### Budgets & Recurring Expenses

| Monthly Budgets | Recurring Expenses |
| :---: | :---: |
| ![Budgets Desktop](docs/screenshots/budgets-desktop.png) | ![Recurring Expenses Desktop](docs/screenshots/recurring-desktop.png) |

### AI Insights & Settings

| AI Financial Insights | Profile Settings (Desktop) | Profile Settings (Mobile) |
| :---: | :---: | :---: |
| ![AI Insights Desktop](docs/screenshots/ai-insights-desktop.png) | ![Settings Desktop](docs/screenshots/settings-desktop.png) | ![Settings Mobile](docs/screenshots/settings-mobile.png) |

---

## Architecture Overview

```text
Browser (React + Vite SPA on Vercel)
  │
  │ HTTPS + Bearer JWT + Strict Origin CORS
  ▼
Vercel Serverless Function (backend/api/index.js ──▶ Express app from backend/server.js)
  │
  ├──▶ Auth, Income, Expense, Budgets, Recurring, Dashboard, AI Routes
  │      │
  │      ├──▶ MongoDB Atlas (cached serverless pool + replica-set transactions)
  │      ├──▶ Cloudinary (memory Multer -> magic-byte check -> upload stream + Claim Token)
  │      └──▶ Google Gemini API (anonymized metrics -> structured JSON insights)
  │
  └──▶ Vercel Cron (/api/v1/internal/cron/maintenance, daily 02:00 UTC)
         └──▶ Reap expired PendingUpload -> Outbox cleanup -> Asset reconciliation
```

For full details on database schemas, transaction boundaries, upload claims, cleanup fencing, and recurring synchronization, see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Project Structure

```text
Expense Tracker/
├── backend/
│   ├── api/index.js               # Vercel serverless handler wrapper
│   ├── config/                    # MongoDB serverless connection & env validation
│   ├── controllers/               # Auth, income, expense, dashboard, budgets, recurring, AI
│   ├── middleware/                # JWT auth, rate limiters, security headers, Multer validation
│   ├── models/                    # Mongoose schemas (User, Income, Expense, Budget, Recurring, AI, Cleanup)
│   ├── routes/                    # Express v1 route modules & internal cron endpoints
│   ├── scripts/                   # Operational & sandbox verification scripts
│   ├── services/                  # AI insights, recurring sync, Cloudinary storage, claim & cleanup workers
│   ├── tests/                     # Automated backend test suite (77 tests)
│   ├── utils/                     # Ledger input validation & isolated XLSX buffer helpers
│   ├── server.js                  # Express app factory & local HTTP server bootstrap
│   └── vercel.json                # Serverless rewrite & daily cron configuration
├── frontend/
│   └── expense-tracker/
│       ├── public/                # Static SVG assets
│       ├── src/
│       │   ├── assets/            # Hero preview assets
│       │   ├── components/        # Charts, modals, cards, layouts, inputs, animations
│       │   ├── context/           # User, Theme, and SmoothScroll providers
│       │   ├── hooks/             # Auth guard, focus trap, delayed loading, reduced motion
│       │   ├── pages/             # Lazy-loaded Auth, Dashboard, Budgets, Recurring, AI, Settings
│       │   └── utils/             # API paths, Axios interceptors, currency/formatting helpers
│       ├── vercel.json            # SPA client-side routing rewrite rules
│       └── vite.config.js         # Vite + React + Tailwind v4 configuration
├── docs/
│   ├── ARCHITECTURE.md            # System design, schemas, transactions & cleanup protocol
│   ├── API.md                     # REST API reference
│   ├── SETUP.md                   # Local development & Vercel deployment guide
│   └── screenshots/               # Desktop & mobile application screenshots
└── README.md
```

---

## Local Setup

Full step-by-step instructions and environment guides are documented in [docs/SETUP.md](docs/SETUP.md).

### Quick Start

```bash
# 1. Clone the repository
git clone https://github.com/rishu2099/expense-tracker.git
cd expense-tracker

# 2. Install & run backend (from backend/)
cd backend
npm install
cp .env.example .env   # Fill in local/sandbox values
npm run dev            # Runs on http://localhost:5000 (or PORT from .env)

# 3. Install & run frontend (from frontend/expense-tracker/)
cd ../frontend/expense-tracker
npm install
cp .env.example .env   # Set VITE_API_BASE_URL=http://localhost:5000 (or 8000)
npm run dev            # Runs on http://localhost:5173
```

---

## Environment Variables

Use the placeholder templates in [backend/.env.example](backend/.env.example) and [frontend/expense-tracker/.env.example](frontend/expense-tracker/.env.example). Never commit `.env` files or secrets.

### Backend (`backend/.env`)

| Variable | Required | Description |
| :--- | :--- | :--- |
| `NODE_ENV` | Recommended | `development` or `production` |
| `PORT` | Local only | HTTP port for `node server.js` (default `5000`) |
| `MONGO_URI` | Yes | MongoDB Atlas replica-set connection string (`mongodb+srv://...`) |
| `JWT_SECRET` | Yes | Random secret >= 32 characters |
| `CLIENT_URL` | Yes in prod | Comma-separated allowed frontend origins (no `*` wildcard) |
| `TRUST_PROXY` | Optional | Non-negative integer proxy hop count (`0`–`10`, e.g. `1` on Vercel) |
| `IMAGE_STORAGE_DRIVER` | Optional | `local` (default) or `cloudinary` |
| `CLOUDINARY_CLOUD_NAME` | When `cloudinary` | Cloudinary cloud name |
| `CLOUDINARY_API_KEY` | When `cloudinary` | Cloudinary API key |
| `CLOUDINARY_API_SECRET` | When `cloudinary` | Cloudinary API secret |
| `GEMINI_API_KEY` | Optional | Google Gemini API key for AI Insights (`503` if unset) |
| `CRON_SECRET` | Prod cron | Random secret >= 32 characters for `/api/v1/internal/cron/*` |

### Frontend (`frontend/expense-tracker/.env`)

| Variable | Required | Description |
| :--- | :--- | :--- |
| `VITE_API_BASE_URL` | Yes in prod | Backend root origin (`https://...`, no trailing path); defaults to `http://localhost:8000` in Vite dev mode |

---

## API Overview

Base URL: `/api/v1` (plus `GET /health` and `/api/v1/internal/cron/*`).

| Domain | Endpoints |
| :--- | :--- |
| **Health** | `GET /health` |
| **Auth & Profile** | `POST /auth/register`, `POST /auth/login`, `GET /auth/getUser`, `PUT /auth/update-profile`, `PUT /auth/change-password`, `PUT /auth/change-email`, `POST /auth/upload-image`, `POST /auth/upload-profile-image` |
| **Dashboard** | `GET /dashboard` |
| **Income** | `POST /income/add`, `GET /income/get`, `GET /income/downloadexcel`, `DELETE /income/:id` |
| **Expenses** | `POST /expense/add`, `GET /expense/get`, `GET /expense/downloadexcel`, `DELETE /expense/:id` |
| **Budgets** | `GET /budgets`, `GET /budgets/summary`, `POST /budgets`, `PUT /budgets/:id`, `DELETE /budgets/:id` |
| **Recurring** | `GET /recurring-expenses`, `POST /recurring-expenses`, `GET /recurring-expenses/:id/history`, `PUT /recurring-expenses/:id`, `PATCH /recurring-expenses/:id/status`, `DELETE /recurring-expenses/:id` |
| **AI Insights** | `GET /ai/insights`, `POST /ai/insights/refresh` |
| **Internal Cron** | `GET\|POST /internal/cron/cleanup`, `/reconcile`, `/maintenance`, `/status` |

Full request/response details and rate limits are documented in [docs/API.md](docs/API.md).

---

## Running Tests & Quality Checks

```bash
# Backend automated test suite (77 tests, offline/mocked)
cd backend
npm test

# Frontend lint & production bundle
cd frontend/expense-tracker
npm run lint
npm run build
```

---

## Future Improvements

- Multi-account email verification & password-reset workflows (reset emails / OTP flow).
- Interactive CSV/OFX bank statement import with category auto-classification.
- Multi-currency conversion snapshots for cross-currency reporting.
- Automated Playwright end-to-end test suite in GitHub Actions CI.
