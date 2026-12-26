# Architecture Overview

This document describes the implemented architecture of the **Expense Tracker** application based on the repository source code.

---

## 1. High-Level Topology

The project is split into two independently deployable Vercel projects in a single Git repository:

1. **Frontend SPA (`frontend/expense-tracker`)**
   - Built with React 19, Vite 8, Tailwind CSS v4, and React Router v7.
   - Deployed as static files on Vercel with client-side fallback rewrites in `frontend/expense-tracker/vercel.json` excluding `assets/`, `favicon.svg`, and `icons.svg`.
   - Configured at build time with `VITE_API_BASE_URL` (strictly validated in `src/utils/apiPaths.js` to require a bare `https://` root origin in production).

2. **Backend API (`backend`)**
   - Express 5 CommonJS application (`backend/server.js`) wrapped for Vercel Serverless Functions via `backend/api/index.js` and `backend/vercel.json` (`"framework": null`, catch-all rewrite to `/api/index.js`, and daily cron schedule `0 2 * * *`).
   - Connects to MongoDB Atlas using a cached serverless pool (`globalThis.__expenseTrackerMongooseCache`, `maxPoolSize: 5`, `minPoolSize: 0`) in `backend/config/db.js`.

---

## 2. Backend Request & Initialization Lifecycle

### Local vs. Serverless Entry
- **Local (`backend/server.js`):** When executed directly (`require.main === module`), `startServer()` validates environment variables (`validateEnv`), connects to MongoDB, verifies recurring-expense indexes (`ensureRecurringIndexesReady`), listens on `PORT`, and wires graceful `SIGINT`/`SIGTERM` handlers.
- **Vercel Serverless (`backend/api/index.js`):**
  - `createServerlessHandler()` runs `ensureServerlessBackendReady()` on cold starts (coalescing concurrent in-flight index checks), validates environment configuration once per warm container (`cachedApp`), and delegates `(req, res)` to the Express app.
  - If MongoDB connection fails, the handler returns HTTP `503` without caching a broken app instance.

### Security Middleware Stack (`backend/server.js`)
1. `app.disable("x-powered-by")` and `app.set("trust proxy", trustProxyHops)` (`TRUST_PROXY` validated integer `0–10`).
2. `securityHeadersMiddleware` adds hardening headers (`X-Content-Type-Options`, frame/referrer/permissions headers, and HSTS in production).
3. Strict `cors` origin validator (`createCorsOriginValidator`) rejecting wildcard `*` and unlisted browser origins with HTTP `403`.
4. `express.json({ limit: "100kb" })` plus centralized JSON syntax/payload-size error handlers preventing internal stack traces or filesystem paths from leaking.
5. `authMiddleware.protect` enforces `Bearer <token>` JWTs (`HS256`), validates strict 24-hex ObjectIds, loads the user, and checks `decoded.tokenVersion === user.tokenVersion`.

---

## 3. Data Models (`backend/models/`)

| Model | Purpose | Key Invariants & Indexes |
| :--- | :--- | :--- |
| `User` | User credentials, currency, avatar metadata, and session epoch | Unique normalized email; `tokenVersion` incremented on password/email updates; `profileImagePublicId` and `profileImageAssetSource` |
| `Income` | User income ledger entries | Scoped by `userId` |
| `Expense` | Manual and recurring-generated expenses | Optional `recurringRuleId`, `occurrenceKey`, and `occurrenceDate`; partial unique index enforcing idempotent occurrence generation per rule |
| `Budget` | Monthly spending limits (`overall` or `category`) | Server-derived `normalizedCategory` (`"__overall__"` for overall); unique `(userId, month, year, normalizedCategory)` |
| `RecurringExpense` | Recurring payment rules (`daily`, `weekly`, `monthly`, `yearly`) | Status (`active`, `paused`, `completed`), anchor fields (`anchorDayOfMonth`, `anchorMonth`, `anchorDayOfWeek`), distributed lock (`processingLockToken`, `processingLockUntil`) |
| `AIInsight` | Cached Gemini AI financial analysis per user | Keyed by `userId` + SHA-256 `dataHash` of the financial snapshot |
| `PendingUpload` | Short-lived upload intent & SHA-256 hashed single-use claim tokens | Tracks `uploading` / `pending` / `claimed` / `aborted` / `expired` states |
| `AssetCleanupFence` | Durable distributed coordination fence for Cloudinary asset deletion | Fence states and `fenceEpoch` prevent racing cleanup against active registrations/profile updates |
| `AssetCleanupOutbox` | Transactional queue for deleting replaced/cleared/orphaned profile images | Written inside the same MongoDB transaction as profile updates; processed with leases and retry backoff |
| `ReconciliationState` | Singleton lease/cursor checkpoint for bounded Cloudinary reconciliation | Coordinates cleanup vs. scan modes across serverless invocations |

---

## 4. Core Subsystems

### A. Two-Phase Cloudinary Upload & Transactional Cleanup (`imageStorageService`, `uploadClaimService`, `assetCleanupService`)
1. **Upload:** `uploadMiddleware.js` enforces a 2 MB limit, single file upload, extension/MIME allowlists, and PNG/JPEG magic-byte inspection using `multer.memoryStorage()` when `IMAGE_STORAGE_DRIVER=cloudinary`.
2. **Claim Issuance:** `authRoutes.js` persists a `PendingUpload` intent before streaming to Cloudinary with deterministic `public_id`s (`expense-tracker/profiles/...`) and tag `managed-profile`, then issues a single-use cryptographic `uploadClaimToken` (stored only as a SHA-256 hash).
3. **Consumption:** `authController.js` (`registerUser` and `updateUserProfile`) atomically consumes the claim inside a MongoDB transaction (`DURABLE_TX_OPTIONS`) and queues any replaced or cleared Cloudinary `publicId` into `AssetCleanupOutbox` in the same transaction.
4. **Cleanup & Reconciliation:** Triggered securely via `/api/v1/internal/cron/*` (`CRON_SECRET` Bearer auth, constant-time SHA-256 comparison). Acquires `AssetCleanupFence` records before calling Cloudinary `uploader.destroy(..., { invalidate: true })` so active user assets are never deleted mid-transaction.

### B. Recurring Expenses Sync (`recurringExpenseService`, `recurringScheduler`)
- Calculates due UTC midnight occurrences deterministically (`daily`, `weekly`, `monthly` with month-end clamping, `yearly` with leap-day handling).
- Triggered on-demand when visiting Recurring Expenses, Expenses, Dashboard, Budgets, or AI Insights, capped at `MAX_GENERATIONS_PER_SYNC = 60` occurrences per rule per sync and guarded by a per-user in-flight coalescing map + MongoDB lease locks and partial unique occurrence index (`E11000` recovery).

### C. AI Spending Insights (`aiService.js`)
- Aggregates authoritative income/expense statistics via MongoDB pipelines (never sending raw database IDs or credentials) and computes a SHA-256 signature of the snapshot.
- Returns cached `AIInsight` documents when data is unchanged unless `refresh=true`.
- Calls Google Gemini (`gemini-3.8-flash` primary with conditional fallback to `gemini-3.5-flash-lite` on `502`/`503`/`504`/timeout within a 16-second shared budget) and stores only valid structured JSON outputs.

---

## 5. Frontend Architecture (`frontend/expense-tracker/src/`)

- **Code Splitting:** `App.jsx` lazy-loads all Auth and Dashboard pages behind React `Suspense` and an `ErrorBoundary`.
- **Routing Guards:** `PublicOnlyRoute` redirects authenticated users away from `/login` and `/singUp`; `ProtectedRoute` enforces authentication for `/dashboard`, `/income`, `/expense`, `/budgets`, `/recurring-expenses`, `/ai-insights`, and `/settings`.
- **API Client (`axiosInstance.js`):** Attaches `Authorization: Bearer <token>`, fails closed if `VITE_API_BASE_URL` is misconfigured in production, and clears the session on `401` (except inline password-verification checks on `/settings`).
- **UX & Accessibility:** Custom `ThemeContext` (`light`/`dark`/`system` persisted in `localStorage`), `SmoothScrollContext` (`lenis` with modal scroll-locking via `useScrollLock`), `useDialogFocusTrap` for accessible modals, and `usePrefersReducedMotion`.
