# S-8 semver と minimatch のセキュリティ更新

`main` の `npm audit` で検出した2件を解消する。Vite の指摘は [PR #155](https://github.com/TonChan0828/PlanDiff/pull/155) で 8.4.4 に更新され、解消済み。

| パッケージ | 重大度 | 更新前 | 更新後 | 告知 |
| --- | --- | --- | --- | --- |
| semver | 中 | 6.3.1、7.8.5 | 6.3.2、7.8.6 | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) |
| minimatch | 低 | 11.0.9 | 11.0.10 | [GHSA-3924-r96c-gp9w](https://github.com/advisories/GHSA-3924-r96c-gp9w) |

semver は開発依存と Next.js のオプション依存 sharp の経路に含まれる。minimatch 11 は typescript-eslint の開発依存。既存の依存条件を満たす修正版をロックファイルに記録する。

## 検証

- `npm ci` でインストールできる。
- `npm audit` と `npm audit --omit=dev` の検出結果がいずれも0件になる。
- 静的検査、既存テスト、本番ビルドが通過する。
