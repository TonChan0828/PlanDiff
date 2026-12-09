/**
 * 本番 migration の計画と適用(P17-3)。仕様: docs/specs/P17-3_本番migrationの自動適用.md
 * このリポジトリはログが公開されるため、CLI の生出力とエラーは表示しない。
 */
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  assertMigrationHistoryMatches,
  listMigrationVersions,
  readMigrationHistory,
} from "./check-migration-history.mjs";
import { classifyMigrations } from "./classify-migrations.mjs";

const APPROVAL_ENVIRONMENT = "production-migration-approval";

/**
 * @typedef {import("./check-migration-history.mjs").MigrationCommandRunner} MigrationCommandRunner
 * @typedef {{ mode: "local" | "linked", password?: string, directory?: string, runner?: MigrationCommandRunner }} Options
 */

/**
 * 本番との差で未適用を決める。過去に失敗・却下した分も次の判定に含まれる。
 * @param {{ local: Set<string>, remote: Set<string> }} history
 * @param {string[]} versions
 */
export function findPendingVersions(history, versions) {
  const files = new Set(versions);
  const remoteOnly = [...history.remote].filter((v) => !files.has(v)).sort();
  if (remoteOnly.length > 0) {
    throw new Error(
      `migration history mismatch (remote-only: ${remoteOnly.join(",")})`,
    );
  }
  return versions.filter((version) => !history.remote.has(version));
}

/** @param {Options} options */
export function planMigrations({
  mode,
  password,
  directory = join(process.cwd(), "supabase/migrations"),
  runner,
}) {
  const versions = listMigrationVersions(directory);
  const history = readMigrationHistory(mode, password, runner);
  const pending = new Set(findPendingVersions(history, versions));
  const files = readdirSync(directory)
    .filter((name) => name.endsWith(".sql") && pending.has(name.slice(0, 14)))
    .sort();
  const result = classifyMigrations(
    files.map((file) => ({
      file,
      sql: readFileSync(join(directory, file), "utf8"),
    })),
  );
  return { files, versions, ...result };
}

/** CLI の stderr から、検証できた値だけを取り出す */
function pushFailure(stderr, files) {
  const applying = [...stderr.matchAll(/^Applying migration (\S+?)\.\.\.$/gm)]
    .map((match) => match[1])
    .at(-1);
  const file = files.includes(applying) ? applying : "unknown";
  const state = /\(SQLSTATE ([0-9A-Z]{5})\)/.exec(stderr)?.[1] ?? "unknown";
  return new Error(
    `Supabase CLI db push failed (file: ${file}, SQLSTATE: ${state})`,
  );
}

/**
 * @param {Options & { approved?: boolean }} options
 * @returns {string[]} 適用したファイル名
 */
export function applyMigrations({ approved = false, ...options }) {
  const { mode, password, runner } = options;
  const plan = planMigrations(options);
  if (plan.files.length === 0) return [];
  // 計画のあとに本番の状態が変わっていても、承認なしで破壊的な変更を流さない
  if (plan.requiresApproval && !approved) {
    throw new Error("approval required for destructive migrations");
  }

  const args = ["db", "push", `--${mode}`, "--yes"];
  if (mode === "linked") args.push("--password", password ?? "");
  const execute = runner ?? spawnSync;
  const result = execute("supabase", args, {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });
  if (result.status !== 0) throw pushFailure(result.stderr ?? "", plan.files);

  assertMigrationHistoryMatches(
    readMigrationHistory(mode, password, runner),
    plan.versions,
  );
  return plan.files;
}

/**
 * GitHub は未作成の Environment を保護なしで自動作成するため、承認者の存在を確かめる。
 * @param {{ repository?: string, token?: string, fetcher?: (url: string, init: RequestInit) => Promise<Response> }} options
 */
export async function assertApprovalEnvironment({
  repository,
  token,
  fetcher = fetch,
}) {
  let protectedByReviewer = false;
  try {
    const response = await fetcher(
      `https://api.github.com/repos/${repository}/environments/${APPROVAL_ENVIRONMENT}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
        },
      },
    );
    if (response.ok) {
      const body = await response.json();
      protectedByReviewer = (body.protection_rules ?? []).some(
        (rule) =>
          rule.type === "required_reviewers" && rule.reviewers?.length > 0,
      );
    }
  } catch {
    protectedByReviewer = false;
  }
  if (!protectedByReviewer) {
    throw new Error(
      `approval environment ${APPROVAL_ENVIRONMENT} has no verifiable required reviewers`,
    );
  }
}

function report(plan) {
  const lines = [
    "## 未適用の migration",
    "",
    ...(plan.files.length ? plan.files.map((f) => `- \`${f}\``) : ["なし"]),
    "",
    `## 承認: ${plan.requiresApproval ? "必要" : "不要"}`,
    "",
    ...plan.findings.map((f) => `- \`${f.file}\` ${f.line}行目: ${f.rule}`),
  ];
  const text = `${lines.join("\n")}\n`;
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  }
}

async function main() {
  const [command, flag] = process.argv.slice(2);
  const mode = flag?.replace(/^--/, "");
  if (mode !== "local" && mode !== "linked") {
    throw new Error("use --local or --linked");
  }
  const options = { mode, password: process.env.SUPABASE_DB_PASSWORD };

  if (command === "plan") {
    const plan = planMigrations(options);
    report(plan);
    if (plan.requiresApproval) {
      await assertApprovalEnvironment({
        repository: process.env.GITHUB_REPOSITORY,
        token: process.env.GITHUB_TOKEN,
      });
    }
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `requires_approval=${plan.requiresApproval}\n`,
      );
    }
  } else if (command === "apply") {
    const applied = applyMigrations({
      ...options,
      approved: process.env.MIGRATION_APPROVED === "true",
    });
    console.log(`Applied migrations: ${applied.join(", ") || "none"}`);
  } else {
    throw new Error("use plan or apply");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    await main();
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "migration apply failed",
    );
    process.exitCode = 1;
  }
}
