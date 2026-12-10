# 仕様書: 本番migrationの自動適用(破壊的な変更は承認制)

- ステータス: 承認済み(2026-12-05)
- 関連: [P17-2](P17-2_本番migration適用前デプロイゲート.md) / [G-111](G-111_本番マイグレーション照合失敗時の公開停止の確認.md) / [運用手順 P17-2](../運用/P17-2_本番migration適用前デプロイゲート.md) / `.github/workflows/production-migration-gate.yml`
- 指示資料: なし(2026-12-05 に `docs/指示資料/` を確認。README のみ)
- 前提コミット: `origin/main` の `74958b2`(#150)

## 目的

本番への migration の適用忘れが多発しているため、`main` へのマージで本番適用まで自動で進むようにする。
通常のマージでは人の操作を不要にし、データを失う可能性がある変更だけを承認で止める。

本仕様は、P17-2 の「本番 migration は自動適用しない」という決定を置き換える。

## 方式の比較

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| A. 完全自動 | マージ → 適用 → 照合 | 仕組みが最小。適用忘れが起きない | 破壊的な SQL もマージだけで本番に流れる |
| **B. 危険なときだけ承認(採用)** | 通常は A。破壊的な SQL を含むときだけ承認待ち | 通常は手放し。危険な変更は流れる前に止まる | 判定が文字列解析になり、見逃しがありうる |
| C. 常に承認 | マージ → 承認 → 適用 → 照合 | 判定が不要 | 承認の押し忘れが残り、目的に反する |

2026-12-05 にユーザーが B を選択した。
Supabase の GitHub Integration に適用を任せる方式は、Vercel の昇格ゲートとの順序をリポジトリで管理できないため採らない。

## 仕様

### 1. ワークフローの構成

`.github/workflows/production-migration-gate.yml` を次の3ジョブにする。起動条件(`main` への push と `workflow_dispatch`)は変えない。

| ジョブ | 実行条件 | Environment | 内容 |
|---|---|---|---|
| `plan` | `main` のみ | `production-migration-check` | 未適用 migration の特定と、破壊的かどうかの判定。本番へは書き込まない |
| `approve` | 破壊的と判定されたときのみ | `production-migration-approval`(新規) | 承認を待つだけ。secrets は持たない |
| `migration-history` | `always()` かつ `main` | `production-migration-check` | 前段の確認 → 適用 → 履歴照合 |

- 最後のジョブの表示名は `Production migration history` のまま変えない(Vercel Deployment Checks がこの名前を参照する)。
- 最後のジョブは `always()` で起動し、次の場合は**失敗**させる。`skipped` で終わらせない。
  - `plan` が成功していない
  - 破壊的と判定されたのに `approve` が成功していない(却下・取り消しを含む)
- 同時実行は `concurrency` の固定グループで直列化し、`cancel-in-progress: false` とする。適用中の run は取り消さない。

### 2. 未適用 migration の特定

- `supabase migration list --linked` の結果を、既存の `parseMigrationHistory` で解析する。
- 未適用は「リポジトリのファイルにあり、本番の履歴にない」timestamp とする。コミットの差分ではなく本番との差で決めるため、過去に失敗・却下した分も次の run の判定対象になる。
- 本番の履歴にだけ存在する timestamp がある場合は、適用せずに失敗する(古い commit の run を再実行した場合もここで止まる)。
- 未適用が0件なら、適用を飛ばして照合だけを行う。

### 3. 破壊的かどうかの判定

新しいスクリプト `scripts/classify-migrations.mjs` が、未適用の各ファイルを判定する。

解析の前処理として、コメント、文字列リテラル、`create function` / `create procedure` の本体は判定対象から除く(関数内の `delete from` は、適用時には実行されないため)。

| 判定 | 対象の文(大文字小文字を区別しない) | 理由 |
|---|---|---|
| 承認が必要 | `drop table` / `drop schema` / `drop type` / `drop view` / `drop materialized view` | データや参照先が消える |
| 承認が必要 | `alter table ... drop [column]`(制約・既定値・NOT NULL の削除は除く) | 列のデータが消える |
| 承認が必要 | `alter table ... alter [column] ... type` | 値の変換で失われる可能性がある |
| 承認が必要 | `rename`(`alter ... rename`) | 適用中の旧コードが壊れる |
| 承認が必要 | `drop function` / `drop procedure` | 適用中の旧コードが呼び出せなくなる |
| 承認が必要 | 最上位の `truncate` / `delete from` / `update` | 既存データを書き換える |
| 承認が必要 | `disable row level security` / `anon` への `grant` | 公開範囲が広がる |
| 承認が必要 | `do` ブロック | 中の処理を判定できない |
| 承認が必要 | 閉じていない引用符・コメントなど、解析できないファイル | 安全と断定できない |
| 自動適用 | 上記以外(`create`、列の追加、`drop policy` / `drop index` / `drop constraint` / `drop trigger` など) | データは失われない |

- 判定結果(ファイル名、該当した規則名、行番号)を GitHub の step summary に出力する。承認者はここと SQL ファイルを見て判断する。
- この判定は取りこぼしがありうる(「運用上の限界」を参照)。

### 4. 承認

- `production-migration-approval` Environment に、Required reviewers としてリポジトリ所有者を設定する。`Prevent self-review` は無効、Deployment branches は `main` のみとする。
- GitHub は未作成の Environment を参照すると保護なしで自動作成する。このため `plan` は、承認が必要なときに GitHub API で同 Environment の Required reviewers の有無を確認し、**設定がなければ失敗する**。
- 却下した場合、run は失敗し、Vercel は昇格しない。migration を修正する PR をマージすれば、次の run で改めて判定する。

### 5. 適用

- `supabase db push --linked` を非対話で実行する。CLI は CI と同じ `2.107.0` に固定する。
- `--include-all`、`--include-seed`、`--include-roles`、`migration repair`、`db reset` は使わない。
- 適用に失敗した場合は、自動の再試行も修復もしない。ジョブを失敗させる。
- このリポジトリは public でログも公開されるため、CLI の生出力は表示しない。失敗時に出すのは、固定のエラー文、対象ファイル名、検証済みの SQLSTATE コードだけにする。詳しい原因は Supabase のログで確認する。
- 適用後に既存の `check-migration-history.mjs --linked` で照合し、一致して初めてジョブを成功させる。

### 6. 文書とルールの更新

- 運用手順を、自動適用・承認・失敗時の対応に書き換える。手動の `db push` は復旧手段として残す。
- P17-2 仕様書に、自動適用の部分は本仕様で置き換えた旨を追記する。
- `db-migration` Skill に、次の2点を追加する。
  - **マージすると本番に適用される**こと
  - 適用中は旧コードが動くため、列の削除・改名は「追加 → コード切り替え → 削除」の別々の PR に分けること
- `docs/開発計画.md` に P17-3 を追加する。

### 7. マージ前の設定

1. `production-migration-approval` Environment を作成し、§4 のとおり設定する。**2026-12-09 に Claude が実施した**(承認者 `TonChan0828`、Prevent self-review 無効、`main` のみ、secrets なし)。
2. Supabase の GitHub Integration による自動適用が無効なこと。**Dashboard の設定は Claude から読めない**ため、あなたがこの PR を承認(マージ)することで、「無効であることを確認した」ものとして扱う。状況証拠として、migration を含む #150 に Supabase の check がなく、リポジトリに Webhook がなく、Supabase のブランチ一覧が空であることを確認した(2026-12-09)。
   - 有効だった場合の影響: ワークフローとは別に Supabase が migration を適用し、**破壊的な変更が承認なしで流れうる**。この経路はリポジトリ側では止められない。
3. 本番に未適用の migration がないこと。**2026-12-09 に Claude が確認した**(`migration list --linked` で全19件が一致、`db push --linked --dry-run` が「Remote database is up to date.」。本番へは書き込んでいない)。

## スコープ外

- 本番データのバックアップと自動ロールバック(戻すときは打ち消す migration を追加する)
- `migration repair` の自動化、schema drift の自動検知
- Preview 環境や Supabase branch への適用
- migration 以外の本番設定(pg_cron ジョブの有効化、Vault、Edge の環境変数など)
- PR 時点での判定結果の表示

## テストシナリオ

### 判定(`classify-migrations.mjs`)

- S1 [単体]: `create table`、列の追加、`create policy`、`grant ... to authenticated` だけのファイルは、自動適用と判定する。
- S2 [単体]: §3 の「承認が必要」な文は、規則ごとに承認が必要と判定し、規則名と行番号を返す。
- S3 [単体]: コメント、文字列リテラル、`create function` の本体にある `delete from` や `drop table` は無視する。タグ付きの dollar quote も同じ扱いにする。
- S4 [単体]: `drop policy` / `drop index` / `drop constraint` / `drop trigger` / `alter column ... drop not null` は自動適用と判定する。`on delete cascade`、`for update`、`grant update` を誤検知しない。
- S5 [単体]: 大文字、改行をまたぐ文、`if exists` 付きでも検出する。関数定義のあとにある最上位の `delete from` を見落とさない。
- S6 [単体]: 閉じていない引用符・コメント・dollar quote があるファイルは、承認が必要と判定する。
- S7 [単体]: 複数ファイルのうち1つでも該当すれば、全体を承認が必要とする。0件なら自動適用とする。
- S8 [単体]: 既存の全 migration ファイルを入力しても例外にならず、`20261129012412_plan_memo_and_series_drag.sql` は `drop function` で承認が必要になる。

### 計画と適用のスクリプト

- S9 [単体]: ファイルにあって本番にない timestamp だけを未適用として返す。本番にだけある timestamp があれば失敗する。
- S10 [単体]: 承認用 Environment が存在しない、または Required reviewers がない場合は失敗する。API エラーも失敗にする。
- S11 [単体]: `db push` が失敗した場合、再試行せずに失敗し、CLI の生出力・接続文字列・パスワードをエラーに含めない。SQLSTATE は形式が正しい場合だけ表示する。
- S12 [単体]: 未適用が0件なら `db push` を呼ばない。

### ワークフローと文書

- S13 [単体]: ワークフローの設定を検証する。ジョブ名 `Production migration history` が残り、最後のジョブが `always()` で前段の失敗・却下を失敗にし、`cancel-in-progress: false` で、禁止した引数とコマンドを含まない。P17-2 の S6(`db push` を含まないこと)は、この仕様変更に合わせて置き換える。

### 結合

- S14 [結合/CI]: 使い捨てのローカル Supabase で、最新の migration が未適用の状態から適用スクリプトを実行すると適用され、続く履歴照合が成功する。もう一度実行しても何も適用せず成功する。
- S15 [結合/CI]: 失敗する SQL の一時ファイルを加えて適用すると失敗し、その migration は履歴に記録されない。

### 本番での確認(マージ後)

- A1 [確認]: migration を含まないマージで、`approve` が飛ばされ、`Production migration history` が成功し、本番に昇格する。
- A2 [確認]: 追加だけの migration を含む次のマージで、人の操作なしに適用と昇格が完了する。
- A3 [確認]: 破壊的な migration を含む次のマージで、承認までの間 Vercel が昇格を保留し、承認後に適用と昇格が完了する。最後のジョブが作られる前の時間も保留されることを確かめる。

A2 と A3 は、確認のためだけの migration は作らず、実際の変更が出た時点で行う。

## 前提の確認結果(2026-12-06、CLI 2.107.0 と使い捨てのローカル DB)

- `db push --yes` は標準入力を閉じた状態で適用できる
- 1ファイル内の途中の文が失敗すると、そのファイル全体が取り消され、履歴に記録されない
- 失敗時は終了コード1で、stderr に `Applying migration <file>...` と `(SQLSTATE xxxxx)` が出る
- **未確認**: 現在の Scoped Personal Access Token と DB パスワードで本番に `db push` できるか(A2 で確定する)

S11 は `tests/lib/supabase/apply-migrations.test.ts`、S14 / S15 は `scripts/verify-migration-apply.mjs`(CI の結合ジョブ)で検証する。
テストの S13 には、適用直前の再判定(承認なしでは破壊的な変更を push しない)も含める。

## 運用上の限界

- 判定は SQL の簡易な解析で、完全ではない。例えば、最上位の `select` で呼んだ関数がデータを消す場合や、値を狭める制約の追加は検出しない。PR で SQL を読むことの代わりにはならない。
- 複数ファイルの適用が途中で失敗すると、先に成功したファイルは適用されたまま残る。
- 適用が終わってから昇格するまで、旧コードが新しいスキーマで動く。
- 承認待ちの間は、後続のマージの run も待たされ、本番への公開が止まる。
- 照合は履歴の timestamp だけを比べる(G-111 から変更なし)。
