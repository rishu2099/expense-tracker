# Setup & Deployment Guide

## Prerequisites

- **Node.js:** `22.x` (pinned in both `package.json` `engines.node`)
- **npm:** `10+`
- **MongoDB:** MongoDB Atlas M0+ cluster (replica set required for multi-document transactions used by recurring expenses and Cloudinary asset cleanup)
- **Cloudinary account** (required when `IMAGE_STORAGE_DRIVER=cloudinary`; optional in local development when `IMAGE_STORAGE_DRIVER=local`)
- **Google Gemini API key** (optional; enables AI Spending Insights)

---

## 1. Local Development Setup

### Clone & Install

```bash
git clone https://github.com/rishu2099/expense-tracker.git
cd expense-tracker
```

#### Backend

```bash
cd backend
npm install
cp .env.example .env
```

Edit `backend/.env` with your local/sandbox credentials:

- `NODE_ENV=development`
- `PORT=8000` (matches frontend dev fallback `http://localhost:8000`)
- `MONGO_URI=mongodb+srv://<username>:<password>@<cluster>.mongodb.net/<db>?retryWrites=true&w=majority`
- `JWT_SECRET=<at-least-32-character-random-secret>`
- `CLIENT_URL=http://localhost:5173,http://127.0.0.1:5173`
- `IMAGE_STORAGE_DRIVER=local` (stores uploads locally in `backend/uploads/`)

Start the backend server:

```bash
npm run dev
```

#### Frontend

```bash
cd ../frontend/expense-tracker
npm install
cp .env.example .env
```

Edit `frontend/expense-tracker/.env`:

```env
VITE_API_BASE_URL=http://localhost:8000
```

Start the Vite dev server:

```bash
npm run dev
```

Open `http://localhost:5173` in your browser.

---

## 2. Running Tests & Checks

### Backend Automated Tests

The backend test suite (`77` tests) runs offline against mocked/in-memory abstractions without requiring live MongoDB or Cloudinary connections:

```bash
cd backend
npm test
```

### Frontend Lint & Production Build

```bash
cd frontend/expense-tracker
npm run lint
npm run build
```

---

## 3. Production Deployment (Vercel)

This repository deploys as **two separate Vercel projects**:

### A. Backend Project (`backend`)
- **Root Directory:** `backend`
- **Framework Preset:** `Other` (also enforced in `backend/vercel.json` via `"framework": null`)
- **Serverless Entry:** `backend/api/index.js` (with `rewrites` routing `/(.*)` to `/api/index.js`)
- **Daily Cron:** `GET /api/v1/internal/cron/maintenance` at `0 2 * * *` UTC (Vercel automatically sends `Authorization: Bearer <CRON_SECRET>` when `CRON_SECRET` is configured)
- **Required Production Environment Variables:**
  - `NODE_ENV=production`
  - `MONGO_URI` (Atlas replica-set connection string; allow Vercel/serverless IP access in Atlas Network Access)
  - `JWT_SECRET` (>= 32 random chars)
  - `CLIENT_URL` (`https://<your-frontend-domain>.vercel.app`)
  - `TRUST_PROXY=1`
  - `IMAGE_STORAGE_DRIVER=cloudinary`
  - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`
  - `CRON_SECRET` (>= 32 random chars)
  - `GEMINI_API_KEY` (optional, for AI Insights)

### B. Frontend Project (`frontend/expense-tracker`)
- **Root Directory:** `frontend/expense-tracker`
- **Framework Preset:** `Vite`
- **Build Command:** `npm run build`
- **Output Directory:** `dist`
- **SPA Routing:** Configured in `frontend/expense-tracker/vercel.json`
- **Required Production Environment Variable:**
  - `VITE_API_BASE_URL=https://<your-backend-domain>.vercel.app` (bare HTTPS origin without trailing slash or path)

---

## 4. Operational Maintenance CLI (`backend/scripts/assetCleanupOps.js`)

For inspecting legacy profile image URLs in a sandbox environment:

```bash
cd backend
# Dry-run classification (defaults to backend/.env.sandbox)
node scripts/assetCleanupOps.js migrate-legacy --limit 500 --batch-size 100
```
