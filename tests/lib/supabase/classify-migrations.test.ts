import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyMigrations,
  classifySql,
} from "../../../scripts/classify-migrations.mjs";

const rules = (sql: string) => classifySql(sql).map((finding) => finding.rule);

describe("migrationの破壊的変更の判定(P17-3)", () => {
  it("S1: 追加だけのSQLは該当なし", () => {
    expect(
      rules(`
        create table public.a (id uuid primary key);
        alter table public.a add column memo text;
        create policy a_select on public.a for select to authenticated using (true);
        grant select on public.a to authenticated;
      `),
    ).toEqual([]);
  });

  it.each([
    ["drop table public.a;", "drop-object"],
    ["drop schema private cascade;", "drop-object"],
    ["drop type public.t;", "drop-object"],
    ["drop view public.v;", "drop-object"],
    ["drop materialized view public.v;", "drop-object"],
    ["alter table public.a drop column memo;", "drop-column"],
    ["alter table public.a drop memo;", "drop-column"],
    ["alter table public.a alter column n type bigint;", "alter-column-type"],
    ["alter table public.a alter n set data type bigint;", "alter-column-type"],
    ["alter table public.a rename column n to m;", "rename"],
    ["alter function public.f() rename to g;", "rename"],
    ["drop function public.f(uuid);", "drop-routine"],
    ["drop procedure public.p();", "drop-routine"],
    ["truncate public.a;", "data-change"],
    ["delete from public.a;", "data-change"],
    ["update public.a set n = 1;", "data-change"],
    ["with d as (delete from public.a returning *) select 1;", "data-change"],
    ["alter table public.a disable row level security;", "disable-rls"],
    ["grant select on public.a to authenticated, anon;", "grant-anon"],
    ['grant select on public.a to "anon";', "grant-anon"],
    ["do $$ begin null; end $$;", "do-block"],
  ])("S2: %s は %s", (sql, rule) => {
    expect(rules(sql)).toContain(rule);
  });

  it("S2: 該当した文の行番号を返す", () => {
    expect(classifySql("select 1;\n\n-- memo\ndrop table public.a;")).toEqual([
      { rule: "drop-object", line: 4 },
    ]);
  });

  it("S3: コメント・文字列・関数本体は無視する", () => {
    expect(
      rules(`
        -- drop table public.a;
        /* delete from public.a; /* nested */ truncate public.a; */
        comment on table public.a is 'x; drop table public.a;';
        select E'it\\'s; drop table public.a';
        create function public.f() returns void language plpgsql as $$
        begin delete from public.a; end $$;
        create function public.g() returns void language sql as $body$
          delete from public.a;
        $body$;
      `),
    ).toEqual([]);
  });

  it("S4: データが消えない変更や似た語は該当なし", () => {
    expect(
      rules(`
        drop policy p on public.a;
        drop index public.i;
        drop trigger t on public.a;
        alter table public.a drop constraint a_check;
        alter table public.a alter column n drop not null;
        alter table public.a alter column n drop default;
        alter table public.a alter column n drop identity if exists;
        create table public.b (a_id uuid references public.a on delete cascade);
        create policy u on public.a for update to authenticated using (true);
        grant update, delete on public.a to authenticated;
        revoke all on public.a from anon;
      `),
    ).toEqual([]);
  });

  it("S5: 大文字・改行・if exists・関数定義の後も検出する", () => {
    expect(rules("DROP\n  TABLE IF EXISTS public.a;")).toEqual(["drop-object"]);
    expect(rules("ALTER TABLE public.a\n  DROP IF EXISTS memo;")).toEqual([
      "drop-column",
    ]);
    expect(
      rules("alter table public.a drop constraint c, drop column memo;"),
    ).toEqual(["drop-column"]);
    expect(
      rules(
        "create function f() returns int language sql as $$ select 1 $$;\ndelete from public.a;",
      ),
    ).toEqual(["data-change"]);
  });

  it.each(["select 'abc", "/* abc", "select $$ abc", 'select "abc'])(
    "S6: 解析できないSQL(%s)は承認が必要",
    (sql) => {
      expect(rules(sql)).toEqual(["unparseable"]);
    },
  );

  it("S7: 1ファイルでも該当すれば全体が承認必要、0件は不要", () => {
    const safe = { file: "1.sql", sql: "create table a (id int);" };
    const danger = { file: "2.sql", sql: "drop table a;" };

    expect(classifyMigrations([safe, danger])).toEqual({
      requiresApproval: true,
      findings: [{ file: "2.sql", rule: "drop-object", line: 1 }],
    });
    expect(classifyMigrations([safe]).requiresApproval).toBe(false);
    expect(classifyMigrations([]).requiresApproval).toBe(false);
  });

  it("S8: 既存の全migrationを判定できる", () => {
    const directory = "supabase/migrations";
    const files = readdirSync(directory)
      .filter((name) => name.endsWith(".sql"))
      .map((file) => ({
        file,
        sql: readFileSync(join(directory, file), "utf8"),
      }));
    const { findings } = classifyMigrations(files);

    expect(findings.filter((f) => f.rule === "unparseable")).toEqual([]);
    expect(findings).toContainEqual(
      expect.objectContaining({
        file: "20261129012412_plan_memo_and_series_drag.sql",
        rule: "drop-routine",
      }),
    );
  });
});
