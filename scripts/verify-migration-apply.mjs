/**
 * 使い捨てのローカル Supabase で、適用スクリプトを実際の CLI に対して検証する(P17-3 S14 / S15)。
 * 一時 migration を追加してローカル DB に書き込むため、`--disposable` を明示する。
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { applyMigrations, planMigrations } from "./apply-migrations.mjs";
import {
  assertMigrationHistoryMatches,
  listMigrationVersions,
  readMigrationHistory,
} from "./check-migration-history.mjs";

if (!process.argv.includes("--disposable")) {
  throw new Error("run only against a disposable local database: --disposable");
}

const directory = join(process.cwd(), "supabase/migrations");
const good = "20990101000000_verify_apply.sql";
const bad = "20990101000001_verify_apply_failure.sql";
const local = { mode: /** @type {const} */ ("local") };
const write = (file, sql) => writeFileSync(join(directory, file), sql);
const matches = () =>
  assertMigrationHistoryMatches(
    readMigrationHistory("local", undefined),
    listMigrationVersions(),
  );

let applied = false;
try {
  write(good, "create table public.p17_3_verify (id int);\n");
  assert.deepEqual(applyMigrations(local), [good]);
  applied = true;
  matches();
  assert.deepEqual(applyMigrations(local), []);
  console.log("S14: pending migration applied once, history matches.");

  write(bad, "create table public.p17_3_partial (id int);\nselect 1/0;\n");
  assert.throws(() => applyMigrations(local), {
    message: `Supabase CLI db push failed (file: ${bad}, SQLSTATE: 22012)`,
  });
  assert.deepEqual(planMigrations(local).files, [bad]);
  // ファイル全体が取り消されていれば、同じ表をもう一度作れる
  write(bad, "create table public.p17_3_partial (id int);\n");
  assert.deepEqual(applyMigrations(local), [bad]);
  console.log("S15: failed migration was rolled back and not recorded.");
} finally {
  // 検証用の表と履歴を戻し、後続の結合テストに影響を残さない
  if (applied) {
    write(
      "20990101000002_verify_apply_cleanup.sql",
      "drop table if exists public.p17_3_verify, public.p17_3_partial;\n",
    );
    applyMigrations({ ...local, approved: true });
    const reverted = spawnSync(
      "supabase",
      [
        "migration",
        "repair",
        "--local",
        "--status",
        "reverted",
        "20990101000000",
        "20990101000001",
        "20990101000002",
      ],
      { encoding: "utf8" },
    );
    for (const file of [good, bad, "20990101000002_verify_apply_cleanup.sql"]) {
      rmSync(join(directory, file), { force: true });
    }
    assert.equal(reverted.status, 0, "failed to restore local history");
    matches();
  } else {
    rmSync(join(directory, good), { force: true });
  }
}
