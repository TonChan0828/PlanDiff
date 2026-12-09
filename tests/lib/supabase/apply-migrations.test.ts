import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyMigrations,
  assertApprovalEnvironment,
  findPendingVersions,
  planMigrations,
} from "../../../scripts/apply-migrations.mjs";

const history = (rows: [string, string][]) =>
  [
    " LOCAL | REMOTE | TIME (UTC)",
    "-------|--------|----------",
    ...rows.map(([local, remote]) => ` ${local} | ${remote} | x`),
  ].join("\n");

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });

const A = "20260101000000";
const B = "20260102000000";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "p17-3-"));
  writeFileSync(join(directory, `${A}_a.sql`), "create table a (id int);");
  writeFileSync(join(directory, `${B}_b.sql`), "create table b (id int);");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

/** migration list は順に lists を返し、db push は push を返す */
function fakeCli(lists: string[], push = ok()) {
  return vi.fn((_command: string, args: string[]) =>
    args[0] === "migration" ? ok(lists.shift()) : push,
  );
}

const pushCalls = (runner: ReturnType<typeof fakeCli>) =>
  runner.mock.calls.filter(([, args]) => args[0] === "db");

const pendingB = history([
  [A, A],
  [B, ""],
]);
const allApplied = history([
  [A, A],
  [B, B],
]);

describe("本番migrationの適用(P17-3)", () => {
  it("S9: ファイルにあって本番にないtimestampだけを未適用とする", () => {
    expect(
      findPendingVersions({ local: new Set([A, B]), remote: new Set([A]) }, [
        A,
        B,
      ]),
    ).toEqual([B]);
  });

  it("S9: 本番にだけあるtimestampがあれば失敗する", () => {
    expect(() =>
      findPendingVersions({ local: new Set([A]), remote: new Set([A, B]) }, [
        A,
      ]),
    ).toThrow(/remote-only: 20260102000000/);
  });

  it("S9: 計画は未適用ファイルだけを判定し、pushしない", () => {
    writeFileSync(join(directory, `${A}_a.sql`), "drop table old;");
    const runner = fakeCli([pendingB]);

    const plan = planMigrations({ mode: "local", directory, runner });

    expect(plan.files).toEqual([`${B}_b.sql`]);
    expect(plan.requiresApproval).toBe(false);
    expect(pushCalls(runner)).toEqual([]);
  });

  it.each([
    [404, {}],
    [500, {}],
    [200, { protection_rules: [] }],
    [200, { protection_rules: [{ type: "branch_policy" }] }],
    [
      200,
      { protection_rules: [{ type: "required_reviewers", reviewers: [] }] },
    ],
  ])("S10: 承認者を確認できない(%s %o)場合は失敗する", async (status, body) => {
    await expect(
      assertApprovalEnvironment({
        repository: "o/r",
        token: "t",
        fetcher: async () => new Response(JSON.stringify(body), { status }),
      }),
    ).rejects.toThrow(/approval environment/);
  });

  it("S10: 通信エラーも失敗にし、承認者があれば通す", async () => {
    await expect(
      assertApprovalEnvironment({
        repository: "o/r",
        token: "t",
        fetcher: async () => {
          throw new Error("network");
        },
      }),
    ).rejects.toThrow(/approval environment/);
    await expect(
      assertApprovalEnvironment({
        repository: "o/r",
        token: "t",
        fetcher: async () =>
          new Response(
            JSON.stringify({
              protection_rules: [
                { type: "required_reviewers", reviewers: [{ type: "User" }] },
              ],
            }),
          ),
      }),
    ).resolves.toBeUndefined();
  });

  it("S11: push失敗は再試行せず、ファイル名とSQLSTATEだけを伝える", () => {
    const runner = fakeCli([pendingB], {
      status: 1,
      stdout: "",
      stderr: `Applying migration ${B}_b.sql...\nERROR: Key (email)=(private@example.test) postgres://u:secret-pw@h (SQLSTATE 23505)`,
    });

    let message = "";
    try {
      applyMigrations({
        mode: "linked",
        password: "secret-pw",
        directory,
        runner,
      });
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toBe(
      `Supabase CLI db push failed (file: ${B}_b.sql, SQLSTATE: 23505)`,
    );
    expect(pushCalls(runner)).toHaveLength(1);
  });

  it("S11: 想定外の形式のエラーは何も引用しない", () => {
    const runner = fakeCli([pendingB], {
      status: 1,
      stdout: "",
      stderr: "Applying migration secret.sql...\n(SQLSTATE secret)",
    });

    expect(() => applyMigrations({ mode: "local", directory, runner })).toThrow(
      /^Supabase CLI db push failed \(file: unknown, SQLSTATE: unknown\)$/,
    );
  });

  it("S12: 未適用が0件ならpushしない", () => {
    const runner = fakeCli([allApplied]);

    expect(applyMigrations({ mode: "local", directory, runner })).toEqual([]);
    expect(pushCalls(runner)).toEqual([]);
  });

  it("S12: 適用後に履歴を照合し、禁止した引数を使わない", () => {
    const runner = fakeCli([pendingB, allApplied]);

    expect(
      applyMigrations({ mode: "linked", password: "pw", directory, runner }),
    ).toEqual([`${B}_b.sql`]);
    expect(pushCalls(runner).map(([, args]) => args)).toEqual([
      ["db", "push", "--linked", "--yes", "--password", "pw"],
    ]);
    expect(runner).toHaveBeenCalledTimes(3);
  });

  it("S12: push後も未適用が残れば失敗する", () => {
    const runner = fakeCli([pendingB, pendingB]);

    expect(() => applyMigrations({ mode: "local", directory, runner })).toThrow(
      /remote-missing/,
    );
  });

  it("S13: 承認がなければ破壊的なmigrationをpushしない", () => {
    writeFileSync(join(directory, `${B}_b.sql`), "drop table a;");
    const blocked = fakeCli([pendingB]);

    expect(() =>
      applyMigrations({ mode: "local", directory, runner: blocked }),
    ).toThrow(/approval required/);
    expect(pushCalls(blocked)).toEqual([]);

    const approved = fakeCli([pendingB, allApplied]);
    applyMigrations({
      mode: "local",
      directory,
      runner: approved,
      approved: true,
    });
    expect(pushCalls(approved)).toHaveLength(1);
  });
});
