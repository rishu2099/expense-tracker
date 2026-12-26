#!/usr/bin/env node
/**
 * Operational CLI for Cloudinary cleanup, legacy migration, and reconciliation.
 * Delegates exclusively to assetCleanupService and imageStorageService.
 */
const fs = require("fs");
const path = require("path");
const dotenv = require("dotenv");

const BACKEND_DIR = path.resolve(__dirname, "..");

const SUPPORTED_COMMANDS = new Set([
  "status",
  "run-outbox",
  "reconcile-phase-a",
  "compact-tombstones",
  "migrate-legacy",
  "retry-dead-letter",
  "verify-search-partition",
]);

const parseFlagValue = (args, flagName) => {
  const prefix = `${flagName}=`;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === flagName) {
      if (i + 1 < args.length) {
        return args[i + 1];
      }
      return null;
    }
    if (typeof arg === "string" && arg.startsWith(prefix)) {
      return arg.slice(prefix.length);
    }
  }
  return null;
};

const hasFlag = (args, flagName) => {
  const prefix = `${flagName}=`;
  return args.some(
    (arg) => arg === flagName || (typeof arg === "string" && arg.startsWith(prefix))
  );
};

const parseOptionalPositiveIntFlag = (args, flagName) => {
  if (!hasFlag(args, flagName)) {
    return undefined;
  }
  const raw = parseFlagValue(args, flagName);
  if (raw === null || raw.trim() === "" || !/^\d+$/.test(raw.trim())) {
    throw new Error(`${flagName} requires a positive integer value`);
  }
  return Number(raw.trim());
};

const resolveEnvSelection = (args, { baseDir = BACKEND_DIR } = {}) => {
  const command = args[0];
  const hasSandboxFlag = args.includes("--sandbox");
  const hasEnvFlag = hasFlag(args, "--env");
  const explicitEnvRaw = parseFlagValue(args, "--env");

  if (hasEnvFlag && (!explicitEnvRaw || !explicitEnvRaw.trim())) {
    throw new Error("--env flag requires a valid environment file path");
  }
  if (hasSandboxFlag && hasEnvFlag) {
    throw new Error("Cannot combine --sandbox and --env flags");
  }

  if (explicitEnvRaw) {
    return {
      mode: "explicit",
      envPath: path.resolve(baseDir, explicitEnvRaw.trim()),
      isolateDotenv: true,
    };
  }

  if (hasSandboxFlag) {
    return {
      mode: "sandbox",
      envPath: path.resolve(baseDir, ".env.sandbox"),
      isolateDotenv: true,
    };
  }

  if (command === "migrate-legacy") {
    if (args.includes("--apply")) {
      throw new Error(
        "migrate-legacy --apply requires explicit --sandbox or --env <path>"
      );
    }
    return {
      mode: "sandbox_default",
      envPath: path.resolve(baseDir, ".env.sandbox"),
      isolateDotenv: true,
    };
  }

  return {
    mode: "default",
    envPath: path.resolve(baseDir, ".env"),
    isolateDotenv: false,
  };
};

const loadCliEnv = (
  args,
  { fsLib = fs, dotenvLib = dotenv, baseDir = BACKEND_DIR } = {}
) => {
  const selection = resolveEnvSelection(args, { baseDir });
  const envBasename = path.basename(selection.envPath);

  if (!fsLib.existsSync(selection.envPath)) {
    throw new Error(`Required environment file does not exist: ${envBasename}`);
  }

  const originalDotenvConfig = dotenvLib.config;
  const loaded = originalDotenvConfig.call(dotenvLib, {
    path: selection.envPath,
    override: selection.isolateDotenv,
  });

  if (loaded?.error) {
    throw new Error(`Failed to load environment file: ${envBasename}`);
  }

  if (selection.isolateDotenv) {
    // Prevent any subsequently required module from calling dotenv.config() and loading backend/.env
    dotenvLib.config = () => ({ parsed: {} });
  }

  return {
    mode: selection.mode,
    envPath: selection.envPath,
    isolated: selection.isolateDotenv,
    restoreDotenv: () => {
      dotenvLib.config = originalDotenvConfig;
    },
  };
};

const runCli = async (
  args = process.argv.slice(2),
  deps = {}
) => {
  const command = args[0];

  if (!command) {
    console.error(
      "Usage: node backend/scripts/assetCleanupOps.js <status|run-outbox|reconcile-phase-a|compact-tombstones|migrate-legacy|retry-dead-letter|verify-search-partition> [options]"
    );
    process.exitCode = 1;
    return;
  }

  if (!SUPPORTED_COMMANDS.has(command)) {
    console.error(`Unknown command: ${command}`);
    process.exitCode = 1;
    return;
  }

  const envState = loadCliEnv(args, deps);

  const connectDB = deps.connectDB || require("../config/db");
  const assetCleanupService =
    deps.assetCleanupService || require("../services/assetCleanupService");
  const imageStorageService =
    deps.imageStorageService || require("../services/imageStorageService");

  let connected = false;
  try {
    await connectDB(process.env.MONGO_URI);
    connected = true;

    if (command === "status") {
      const status = await assetCleanupService.getCleanupOperationalStatus();
      console.log(JSON.stringify(status, null, 2));
      if (
        status.reconciliation?.blockedReason ||
        status.reconciliation?.tieOverflowBlocked
      ) {
        process.exitCode = 2;
      }
      return;
    }

    if (command === "migrate-legacy") {
      const dryRun = !args.includes("--apply");
      const maxRecords = parseOptionalPositiveIntFlag(args, "--limit");
      const batchSize = parseOptionalPositiveIntFlag(args, "--batch-size");
      const startAfterId = parseFlagValue(args, "--after");

      const options = { dryRun };
      if (maxRecords !== undefined) {
        options.maxRecords = maxRecords;
      }
      if (batchSize !== undefined) {
        options.batchSize = batchSize;
      }
      if (startAfterId !== null) {
        options.startAfterId = startAfterId;
      }

      const summary = await assetCleanupService.migrateLegacyProfilePublicIds(
        options
      );
      console.log(JSON.stringify(summary, null, 2));
      return;
    }

    if (command === "run-outbox") {
      const reap = await assetCleanupService.reapExpiredPendingUploads();
      const outbox = await assetCleanupService.runCleanupOutboxBatch();
      console.log(JSON.stringify({ reap, outbox }, null, 2));
      if (outbox.blocked) process.exitCode = 2;
      return;
    }

    if (command === "reconcile-phase-a") {
      const reconcile = await assetCleanupService.reconcileCloudinaryAssets();
      console.log(JSON.stringify(reconcile, null, 2));
      if (reconcile.blocked || reconcile.tieOverflowBlocked) {
        process.exitCode = 2;
      }
      return;
    }

    if (command === "compact-tombstones") {
      const compacted = await assetCleanupService.compactUnverifiedTombstones();
      console.log(JSON.stringify(compacted, null, 2));
      return;
    }

    if (command === "retry-dead-letter") {
      const outboxId = args[1];
      const operator = parseFlagValue(args, "--operator") || "cli-operator";
      const updated = await assetCleanupService.retryDeadLetterOutbox({
        outboxId,
        operator,
      });
      console.log(
        JSON.stringify(
          {
            id: updated._id,
            status: updated.status,
            attempts: updated.attempts,
          },
          null,
          2
        )
      );
      return;
    }

    if (command === "verify-search-partition") {
      const nowIso = new Date().toISOString();
      const folder = imageStorageService.MANAGED_PROFILE_FOLDER;
      const base = await imageStorageService.searchManagedProfileAssets({
        expression: `resource_type:image AND tags="managed-profile" AND created_at<="${nowIso}"`,
        maxResults: 1,
      });
      const signup = await imageStorageService.searchManagedProfileAssets({
        expression: `resource_type:image AND tags="managed-profile" AND created_at<="${nowIso}" AND public_id="${folder}/signup-*"`,
        maxResults: 1,
      });
      const user = await imageStorageService.searchManagedProfileAssets({
        expression: `resource_type:image AND tags="managed-profile" AND created_at<="${nowIso}" AND public_id="${folder}/user-*"`,
        maxResults: 1,
      });
      const rest = await imageStorageService.searchManagedProfileAssets({
        expression: `resource_type:image AND tags="managed-profile" AND created_at<="${nowIso}" AND NOT (public_id="${folder}/signup-*" OR public_id="${folder}/user-*")`,
        maxResults: 1,
      });
      console.log(
        JSON.stringify(
          {
            totalCount: base.totalCount,
            signupCount: signup.totalCount,
            userCount: user.totalCount,
            restCount: rest.totalCount,
            sumMatchesTotal:
              signup.totalCount + user.totalCount + rest.totalCount >=
              base.totalCount,
          },
          null,
          2
        )
      );
      return;
    }
  } finally {
    if (connected) {
      await connectDB.closeDB();
    }
    envState.restoreDotenv();
  }
};

if (require.main === module) {
  runCli().catch((err) => {
    console.error("CLI operation failed:", err?.message || "Unknown error");
    process.exitCode = 1;
  });
}

module.exports = {
  SUPPORTED_COMMANDS,
  parseFlagValue,
  resolveEnvSelection,
  loadCliEnv,
  runCli,
};
