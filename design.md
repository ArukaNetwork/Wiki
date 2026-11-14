# やりたいこと
MediaWiki を置き換えることを目的とした静的サイトジェネレータの構成を構築する。

# 環境
- コード管理: GitHub
- 動作環境: Cloudflare Workers

# 要件
- markdown で記事を記述できること
- Cloudflare Workers のデプロイ工程でページを生成できること
- Wikipedia (MediaWiki) のようにサイト内の検索ができること

# 前提
- 移行元: MediaWiki 1.42.1 (https://wiki.aruka.online, `/wiki/記事名` 形式)
- 記事数は最大 50 程度。編集は Git のみ (ブラウザ編集なし)
- 一般公開する

# 決定事項

## 構成
| 層 | 採用 | 備考 |
|---|---|---|
| SSG | Astro 7 (+ `@astrojs/markdown-remark`) | 出力は静的 HTML のみ |
| Wiki 記法 | 自作 remark プラグイン (`src/lib/remark-wiki.ts`) | `[[記事]]`・赤リンク・`[[ファイル:...]]` |
| 日本語の強調 | `remark-cjk-friendly` | `**「太字」**です` が崩れないようにする |
| 検索 | Pagefind (Extended 版、日本語分かち書き対応) | ビルド後にインデックス生成、ブラウザ内で検索 |
| 配信 | Workers Static Assets + 小さな Worker (`worker/index.ts`) | Worker は静的ファイルに該当しない要求だけを処理 |
| ビルド/デプロイ | Workers Builds (GitHub 連携) | build: `npm run build` / deploy: `npx wrangler deploy` |

## URL
- 記事: `/wiki/記事名` (空白は `_`。MediaWiki と同じ)。実体は `dist/wiki/記事名.html`
- `:` を含む URL は `%3A` で生成する (静的配信側が `%3A` 形式へ 307 転送するため)
- 特別ページ: `/wiki/特別:全ページ`, `特別:最近の更新`, `特別:おまかせ表示`, `特別:検索`
- Worker による転送 (301):
  - `/`, `/wiki/` → メインページ
  - `/index.php?title=X`, `/index.php/X`, `/index.php?search=X` → 新 URL
  - `/wiki/ファイル:X`, `/images/a/ab/X`, `/images/thumb/...` → その画像の現在の URL
  - 空白入り・先頭小文字の URL → 正規の URL
- 別名 (`aliases`) は `/wiki/別名` に転送用ページを生成する (MediaWiki のリダイレクト相当)
- 画像: 記事フォルダの画像は `/images/<記事フォルダ>/<ファイル>`、共通画像は `/images/<ファイル>`。
  旧 URL の転送には、ビルド時に生成する `dist/wiki-image-map.json` (画像名 → URL) を使う

## 記事と画像の置き方
- 画像を使う記事は記事フォルダ (`content/wiki/<記事>/index.md` + 画像) にまとめる。画像のない記事は `.md` 1 つでもよい
- `[[ファイル:名前]]` は 記事自身のフォルダ → 共通画像 (`public/images/`) → 他の記事フォルダ の順に探す
- 記事フォルダ内のファイルは、ビルド時に `src/integrations/wiki-assets.ts` が `dist/images/` へコピーする (開発サーバーでは直接配信)
- 最終更新日は、記事フォルダ内のどれか (画像を含む) が最後に変更された日時

## Wiki 機能
- 実装: 内部リンク、赤リンク、リンク元一覧、別名 (リダイレクト)、目次 (見出し 4 つ以上で自動)、全ページ、最近の更新、おまかせ表示、全文検索、記事名完全一致での直接移動、404 ページ
- 最終更新日・最近の更新は `git log` から取得する
- 履歴・編集は GitHub へのリンクで代用 (`src/site.config.ts` の `repoUrl` を設定すると表示)
- 見送り: カテゴリ (移行元で未使用)、テンプレート、ノート・利用者ページ

## 移行
- 移行元のデータは `migration/raw/` に保存済み (編集履歴・利用者ページを含むため Git には入れず、手元でのみ保管)
  - `pages.json`: 全ページの最新 wikitext
  - `images.json` / `images/`: 画像 59 件 (SHA-1 照合済み)。使われている 54 件は各記事フォルダへ、未使用の 5 件は `public/images/` へ
  - `export-full-history.xml`: 全履歴の XML (保管用)
- 変換: `npm run migrate` (`migration/convert.mjs`)。既存ファイルは `--force` なしでは上書きしない
- 移行しなかったもの: `Index.php?title=カテゴリ:サーバー` (誤作成)、利用者ページ、テンプレート、`MediaWiki:Sidebar` (`content/sidebar.yaml` に手で移植)

## 注意点
- 赤リンクやリンク元は他の記事に依存するため、ビルド時に Astro のコンテンツキャッシュ (`node_modules/.astro`) を消して毎回すべて描き直す
- Workers Builds が浅いクローンで取得する場合、最終更新日がすべて同じになる可能性がある (要確認)
- 画像は 1 ファイル 25MiB まで (Workers Static Assets の制限)。現状の最大は 8MB
- `astro dev` は常駐する。止めるときは `npx astro dev stop`
