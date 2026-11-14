// 記事フォルダ (content/wiki/<記事>/) に置いた画像などを /images/<記事>/<ファイル>
// (動画は /videos/<記事>/<ファイル>) で公開する。
//   build: dist/images/ へコピーし、旧 URL 転送用の対応表 dist/wiki-image-map.json を書き出す
//   dev:   開発サーバーで content/wiki/ から直接配信する
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { CONTENT_DIR, listBundleAssets, loadIndex, publicPath } from "../lib/wiki";

export const IMAGE_MAP_FILE = "wiki-image-map.json";

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

export default function wikiAssets(): AstroIntegration {
  return {
    name: "wiki-assets",
    hooks: {
      "astro:server:setup": ({ server }) => {
        server.middlewares.use((req, res, next) => {
          const url = req.url?.split("?")[0] ?? "";
          const prefix = ["/images/", "/videos/"].find((p) => url.startsWith(p));
          if (!prefix) return next();
          let rel: string;
          try {
            rel = decodeURIComponent(url.slice(prefix.length));
          } catch {
            return next();
          }
          const file = path.join(CONTENT_DIR, rel);
          // content/wiki の外や記事本体 (.md) は配信しない
          if (!file.startsWith(CONTENT_DIR + path.sep) || file.endsWith(".md") || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            return next();
          }
          res.setHeader("Content-Type", MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream");
          res.setHeader("Accept-Ranges", "bytes");
          // 動画のシークに必要な Range リクエスト (bytes=開始-終了) に対応する
          const size = fs.statSync(file).size;
          const range = req.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
          if (range && (range[1] || range[2])) {
            const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
            const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
            if (start > end || start >= size) {
              res.statusCode = 416;
              res.setHeader("Content-Range", `bytes */${size}`);
              return res.end();
            }
            res.statusCode = 206;
            res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
            res.setHeader("Content-Length", String(end - start + 1));
            return void fs.createReadStream(file, { start, end }).pipe(res);
          }
          res.setHeader("Content-Length", String(size));
          fs.createReadStream(file).pipe(res);
        });
      },

      "astro:build:done": ({ dir, logger }) => {
        const out = fileURLToPath(dir);
        const assets = listBundleAssets();
        for (const { dir: d, name } of assets) {
          const dest = path.join(out, publicPath(d, name));
          if (fs.existsSync(dest)) throw new Error(`公開先が重複しています: ${publicPath(d, name)}`);
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(path.join(CONTENT_DIR, d, name), dest);
        }
        logger.info(`記事フォルダのファイル ${assets.length} 件を images/・videos/ へコピーしました`);

        // 旧 MediaWiki の画像 URL (/images/a/ab/名前.png など) を転送するための 名前 → URL 対応表
        const map: Record<string, string> = {};
        const index = loadIndex();
        for (const [key, images] of index.images) {
          const img = images.find((i) => i.dir === null) ?? images[0];
          map[key.replace(/ /g, "_")] = img.url;
        }
        fs.writeFileSync(path.join(out, IMAGE_MAP_FILE), JSON.stringify(map));
      },
    },
  };
}
