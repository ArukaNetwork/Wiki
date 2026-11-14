# ArukaNetwork Wiki

Markdown で書いた記事を Astro で静的サイトにし、Cloudflare Workers で配信する Wiki です。
設計の背景は [design.md](design.md) を参照してください。

## 記事を書く

`content/wiki/` に記事を置きます。置き方は 2 通りあります。

```
content/wiki/
├── Tos.md                 画像のない記事は .md 1 つでよい
└── BoooomServer/          画像を使う記事はフォルダにまとめる (記事フォルダ)
    ├── index.md           記事本文 (BoooomServer.md など別の名前でもよい)
    ├── Boom-game.gif
    └── Boom-title-img-aruka.png
```

```md
---
title: 記事名            # 省略するとファイル名 (index.md ならフォルダ名) が記事名になる。_ は空白扱い
aliases: [別名, 旧記事名] # 任意。/wiki/別名 からこの記事へ転送される
toc: false               # 任意。目次の表示 (省略時は見出しが 4 つ以上で表示)
---

本文は Markdown (GFM) で書きます。
```

### Wiki 記法

Markdown に加えて、MediaWiki と同じ書き方のリンクと画像が使えます。

| 書き方 | 意味 |
|---|---|
| `[[記事名]]` | 記事へのリンク。存在しない記事は赤リンクになる |
| `[[記事名\|表示名]]` | 表示名を変える |
| `[[記事名#節]]` / `[[#節]]` | 節へのリンク |
| `[[ファイル:画像.png]]` | 画像を表示 (探す場所は下記) |
| `[[ファイル:画像.png\|サムネイル\|説明文]]` | 説明文付きのサムネイル (右寄せ、幅 220px) |
| `[[ファイル:画像.png\|300px]]` / `\|300x200ピクセル` | 大きさの指定 (拡大はしない) |
| `[[ファイル:画像.png\|なし\|フレーム]]` | 配置 (`左` `右` `中央` `なし`) と枠 (`フレーム` `フレームなし` `境界`) |
| `[[ファイル:画像.png\|link=記事名]]` / `\|alt=代替文` | 画像のリンク先・代替テキスト |
| `[[:ファイル:画像.png]]` | 画像を埋め込まず、画像へのリンクにする |

表の中では `|` を `\|` と書く必要があります (例: `[[ファイル:a.png\|300px]]`)。

### 画像・動画

画像と動画の貼り方 (オプションの意味や表示例) は、Wiki 内のヘルプページ
[`ヘルプ:画像と動画`](content/wiki/ヘルプ_画像と動画.md) にまとめています。ビルド後は `/wiki/ヘルプ:画像と動画` で表示例も確認できます。

`[[ファイル:画像.png]]` の画像は次の順に探します。MediaWiki と同じく、名前だけで参照できます。

1. その記事の記事フォルダ (`content/wiki/<記事>/`)
2. 共通画像 (`public/images/`)。複数の記事で使う画像はここに置く
3. 他の記事の記事フォルダ

別の記事フォルダの画像をはっきり指定したいときは `[[ファイル:BoooomServer/Boom-game.gif]]` と書けます。
公開 URL は `/images/<記事フォルダ>/<ファイル>` (共通画像は `/images/<ファイル>`) です。
動画 (mp4・webm) は `/videos/...` で公開され、iPhone で再生できるよう Worker が部分取得 (Range) に応答します。
ファイル名の空白は `_` にしてください。

### サイドバー

左のメニューは `content/sidebar.yaml` で編集します。

## 手元で確認する

```sh
npm install
npm run dev       # http://localhost:4321/wiki/メインページ (検索は使えない。止めるときは npx astro dev stop)
npm run preview   # 本番と同じ構成 (ビルド + Worker) を http://localhost:8787 で起動
```

## デプロイ

Cloudflare の Workers Builds で GitHub リポジトリを接続し、次のように設定します。

- ビルドコマンド: `npm run build`
- デプロイコマンド: `npx wrangler deploy`

push するとビルドとデプロイが自動で行われます。
「編集」「履歴」リンクを出すには `src/site.config.ts` の `repoUrl` を設定してください。

## ディレクトリ構成

```
content/wiki/        記事 (画像を使う記事はフォルダごと)
content/sidebar.yaml サイドバー
public/images/       共通画像
src/lib/             Wiki 機能 (リンク解決・remark プラグイン)
src/integrations/    記事フォルダの画像の公開 (ビルド時コピー・開発時配信)
src/pages/           ページ (/wiki/[...slug], 404)
src/components/      目次・特別ページ
worker/index.ts      旧 MediaWiki URL の転送と 404
migration/           MediaWiki からの移行スクリプト (元データ migration/raw/ は Git 管理外)
```
