import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(
  ".github/workflows/production-migration-gate.yml",
  "utf8",
);

/** jobs 直下の1ジョブ分のYAMLを取り出す */
function job(id: string) {
  const match = new RegExp(`\\n  ${id}:\\n([\\s\\S]*?)(?=\\n  \\S|$)`).exec(
    workflow,
  );
  expect(match, id).not.toBeNull();
  return match![1]!;
}

describe("本番migrationワークフロー(P17-3)", () => {
  it("S13: 適用ジョブはVercelが参照する名前のまま、必ず実行される", () => {
    const final = job("migration-history");

    expect(final).toMatch(/name: Production migration history/);
    expect(final).toMatch(/needs: \[plan, approve\]/);
    expect(final).toMatch(/if: \$\{\{ always\(\) && github\.ref/);
    expect(final).toMatch(/PLAN_RESULT" != success[\s\S]*exit 1/);
    expect(final).toMatch(/APPROVE_RESULT" != success[\s\S]*exit 1/);
  });

  it("S13: 承認ジョブは破壊的なときだけ動き、secretsを持たない", () => {
    const approve = job("approve");

    expect(approve).toMatch(/requires_approval == 'true'/);
    expect(approve).toMatch(/environment: production-migration-approval/);
    expect(approve).not.toMatch(/secrets\./);
  });

  it("S13: run は直列で取り消さず、禁止した操作を含まない", () => {
    const sources =
      workflow + readFileSync("scripts/apply-migrations.mjs", "utf8");

    expect(workflow).toMatch(/cancel-in-progress: false/);
    expect(sources).not.toMatch(
      /--include-all|--include-seed|--include-roles|migration["', ]+repair|db["', ]+reset/,
    );
  });
});
