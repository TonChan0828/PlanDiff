# 本番migration適用前のデプロイゲート

`main` へのマージ後、GitHub Actionsが本番Supabaseへ未適用のmigrationを適用し、履歴がリポジトリと一致した後にだけ、VercelのProduction deploymentを本番ドメインへ昇格させる([P17-3](../specs/P17-3_本番migrationの自動適用.md))。データを失う可能性がある変更は、承認するまで適用しない。

## 初回設定

### GitHub Environment

1. GitHub repositoryの **Settings → Environments** で `production-migration-check` Environmentを作成する。
2. Deployment branchesを `main` のみに制限する。
3. Environment secretsに次の3つを登録する。

   - `SUPABASE_ACCESS_TOKEN`: `supabase link` に使うScoped Personal Access Token。対象ProjectのProject Settings、API Keys、API Key Secretsを読む権限を与える。
   - `SUPABASE_PROJECT_REF`: Supabase Project Settingsに表示されるProject reference ID。
   - `SUPABASE_DB_PASSWORD`: 対象ProjectのDatabase password。

SupabaseではCI用に権限を絞ったScoped Personal Access Tokenを使う。値をGitHub Actionsのログやコードへ貼り付けない。

### 承認用の GitHub Environment(P17-3)

1. **Settings → Environments** で `production-migration-approval` を作成する。
2. **Required reviewers** にリポジトリ所有者を設定する。**Prevent self-review** は無効にする。
3. Deployment branchesを `main` のみに制限する。secretsは登録しない。

承認が必要なのにRequired reviewersを確認できない場合、`Plan production migrations` は失敗する。

Supabase DashboardのGitHub Integrationによる自動適用は無効にする(Dashboardの設定はリポジトリからは読めない。P17-3のPRを承認することで、無効の確認を済ませたものとする)。初回の自動実行の前に、`npx supabase db push --linked --dry-run` で意図しない未適用migrationがないことを確認する。

### Vercel Deployment Checks

1. Vercel ProjectのGit設定でGitHub repository連携を確認する。
2. Production Environment設定で自動aliasingを有効にする。
3. **Project Settings → Deployment Checks → Add Checks → GitHub** を開き、`Production migration readiness` workflowの `Production migration history` checkを追加する。
4. 次のProduction deploymentでcheckが待機状態になり、GitHub workflow成功後に本番ドメインへ昇格することを確認する。

このDashboard設定が済む前は、GitHub workflowが失敗してもVercelの昇格は止まらない。Vercelの **Force Promote** はcheckを迂回できるため、migration未適用のまま使用しない。

## migrationを含む変更の運用

**マージすると本番に適用される。** SQLはPRで確認する。

1. mainへのmergeで `Production migration readiness` が起動する。
2. `Plan production migrations` が、本番との差から未適用のmigrationを特定し、破壊的な変更かを判定する。結果はrunのsummaryに出る。
3. 破壊的な場合だけ `Approve destructive migrations` が承認待ちになる。summaryとSQLファイルを確認し、**Review deployments** で承認または却下する。
4. `Production migration history` が `supabase db push` で適用し、履歴を照合する。成功するとVercelが本番ドメインへ昇格する。

承認が必要になる変更は、テーブル・スキーマ・型・ビューの削除、列の削除と型変更、改名、関数の削除、直接実行する `truncate` / `delete` / `update`、RLSの無効化、`anon` へのgrant、`do` ブロック、解析できないSQL。判定は簡易な解析なので、取りこぼしがありうる。

承認待ちの間は、後続のmergeのrunも待たされ、本番への公開が止まる。

### 失敗・却下したとき

- **適用の失敗**: ログには固定のエラー文、ファイル名、SQLSTATEだけが出る(リポジトリが公開のため)。詳しい原因はSupabaseのログで確認する。失敗したファイルは取り消されるが、先に成功したファイルは適用されたまま残る。修正はPRで行う。自動の再試行・修復はしない。
- **却下**: migrationを修正するPRをmergeする。未適用のファイルが残っていれば、次のrunで再び判定される。
- **手動で復旧する場合**: `npx supabase db push --linked --dry-run` で予定を確認してから `npx supabase db push --linked` を実行し、runを **Re-run jobs** する。
- Re-runで成功しても、Vercel側でcheckが失敗と確定したdeploymentは自動で昇格しないことがある。`vercel inspect plandiff.vercel.app` で本番ドメインの指す先を確認し、違えば `vercel promote <deployment-url>` を実行する(`409 already the current production deployment` は昇格済み)。

`migration repair` は自動実行しない。戻すときは、打ち消すmigrationを追加する。

## このcheckが確認する範囲と、確認しないもの

- **確認する**: `supabase/migrations/` のファイル名のタイムスタンプと、本番の `schema_migrations` の履歴が一致すること(`scripts/check-migration-history.mjs`)
- **確認しない**: テーブル定義・列・制約・RLSポリシー・GRANT・関数の中身。履歴が一致していても、本番を手で変更した(ダッシュボード直編集など)場合や、migration を途中まで適用して止まった場合のずれは検知しない

### 範囲外のずれを確認する運用

migration を含むリリースの前後(特に本番へ `db push` した直後)に、読み取りのみのコマンドで本番と migration の差を見る。

```
npx supabase db diff --linked --schema public,private
```

- 本番へは書き込まない(本番の現状と、migration から再現したスキーマを比較するだけ)。比較用に Docker のコンテナを一時的に起動する
- 前提: `supabase link` 済みであること、Docker が起動していること(比較用の一時コンテナを使う)、本番の DB に接続できること
- `--schema` に指定したスキーマだけを比較する。RLS のヘルパー関数は `private` に置く方針なので、`public,private` の両方を指定する。それ以外のスキーマ(`auth` など Supabase の管理分)は対象外
- 「No schema changes found」なら、指定したスキーマに履歴外のずれはない
- 差分が出たら、本番を直接変更した変更か、migration の漏れかを確認し、migration を追加して揃える(ダッシュボードで直さない)
- 2026-11-24 に `--schema public` と `--schema public,private` で実行し、どちらも差分なし(G-111)

## Vercel の設定の確認方法

Vercel の Dashboard か Checks v2 API で、公開前のチェック設定を確認できる。

- Dashboard は Vercel → Project (plandiff) → Settings → Deployment Checks を開く。
- API は `vercel api "/v2/projects/<project-id>/checks?teamId=<team-id>"` で一覧を取得する。対象の設定は `source.kind: git-provider`、`source.provider: github`、`source.externalCheckName: Production migration history`、`blocks: deployment-alias`、`targets: ["production"]`。
- 履歴は `/v2/projects/<project-id>/checks/<check-id>/runs` から取得する。`deploymentId` と `externalUrl` で Vercel のデプロイと GitHub Actions のジョブを対応づける。

### 2026-11-28 の確認結果

- 設定は Checks v2 API から取得し、上記の全項目が一致していた。プロジェクト API でも GitHub 連携と本番ドメインの自動割り当てを確認した。
- 失敗時は、2026-10-25 のデプロイ `dpl_5K8TkWF897iASosmbsoBunBooxVH` に `failed` が記録されていた。当日の運用ログではマイグレーション適用前に公開が保留され、本番ドメインは前のデプロイを指していた。[GitHub Actions の失敗記録](https://github.com/TonChan0828/PlanDiff/actions/runs/40154132133/job/121051719188)・[当日の運用ログ](../logs/2026-10-25.md#本番の環境変数登録と公開)
- 成功時は、コミット `be0ca48` のデプロイ `dpl_HuBUv4ddT6siUghzCGejtgdgLkwy` で `succeeded` を確認した。Vercel の記録では、ビルドが `READY` になってからチェック完了まで526ミリ秒、本番ドメインの割り当てまで745ミリ秒かかった。チェックが成功してから公開され、デプロイは `PROMOTED` になった。[GitHub Actions の成功記録](https://github.com/TonChan0828/PlanDiff/actions/runs/45625784114/job/139245469063)
- 承認済みの G-111 仕様に沿って、履歴を読み取る方法で失敗と成功を確認した。

Supabase GitHub IntegrationがDashboardで別途有効な場合、このWorkflowとは独立してmigrationを適用することがある。本PRはその外部設定を確認・変更しない。Deployment Checkはremote履歴が一致するまでアプリの昇格を保留する。

参照: [Supabase database migrations](https://supabase.com/docs/guides/deployment/database-migrations)、[Supabase Personal Access Tokens](https://supabase.com/docs/guides/platform/personal-access-tokens)、[Vercel Deployment Checks](https://vercel.com/docs/deployment-checks)、[Vercel REST API](https://vercel.com/docs/rest-api)
