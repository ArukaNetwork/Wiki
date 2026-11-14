// 次のリクエストを処理する Worker。
//   - 静的ファイル (dist/) に該当しないもの: 旧 MediaWiki の URL を転送し、それ以外は 404 ページを返す
//   - /videos/*: wrangler.jsonc の run_worker_first により常にここを通る。
//     Workers Static Assets は Range リクエストに 206 で応えないため (iPhone の Safari で動画が再生できない)、
//     ここで必要な範囲だけを切り出して返す
import { site, special } from "../src/site.config";

interface Env {
  ASSETS: Fetcher;
}

const FILE_NS = /^(ファイル|File|画像|Image|メディア|Media):/i;

function wikiPath(title: string): string {
  const t = title.replace(/ /g, "_").trim();
  const slug = t.charAt(0).toUpperCase() + t.slice(1);
  return "/wiki/" + encodeURIComponent(slug).replace(/%2F/gi, "/");
}

// 画像名 → 公開 URL の対応表 (ビルド時に dist/wiki-image-map.json として生成される)
let imageMap: Promise<Record<string, string>> | undefined;

async function imagePath(env: Env, url: URL, name: string): Promise<string> {
  const n = name.replace(/ /g, "_");
  const key = n.charAt(0).toUpperCase() + n.slice(1);
  imageMap ??= env.ASSETS.fetch(new URL("/wiki-image-map.json", url))
    .then((r) => (r.ok ? r.json() : {}))
    .catch(() => ({}));
  return (await imageMap)[key] ?? "/images/" + encodeURIComponent(key);
}

function redirect(url: URL, pathname: string): Response {
  return Response.redirect(new URL(pathname, url).toString() + url.hash, 301);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    let path: string;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      path = url.pathname;
    }

    if (url.pathname.startsWith("/videos/")) return serveWithRange(request, env);

    // トップページ
    if (path === "/" || path === "/wiki" || path === "/wiki/") return redirect(url, wikiPath(site.mainPage));

    // /index.php?title=記事名 , /index.php/記事名 , /index.php?search=語
    if (path === "/index.php" || path.startsWith("/index.php/")) {
      const search = url.searchParams.get("search");
      if (search) return redirect(url, `${wikiPath(special.search)}?search=${encodeURIComponent(search)}`);
      const title = url.searchParams.get("title") ?? path.slice("/index.php/".length);
      if (!title) return redirect(url, wikiPath(site.mainPage));
      if (FILE_NS.test(title)) return redirect(url, await imagePath(env, url, title.replace(FILE_NS, "")));
      return redirect(url, wikiPath(title));
    }

    if (path.startsWith("/wiki/")) {
      const title = path.slice("/wiki/".length);
      // /wiki/ファイル:名前 → 画像そのもの
      if (FILE_NS.test(title)) return redirect(url, await imagePath(env, url, title.replace(FILE_NS, "")));
      // 空白入り・先頭小文字などの表記揺れは正規の URL へ (MediaWiki と同じ)
      const canonical = wikiPath(title);
      if (canonical !== url.pathname && decodeURIComponent(canonical) !== path) return redirect(url, canonical);
    }

    // MediaWiki の画像 URL: /images/a/ab/名前.png , /images/thumb/a/ab/名前.png/220px-名前.png
    const thumb = path.match(/^\/images\/thumb\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+)\/[^/]+$/);
    const orig = path.match(/^\/images\/[0-9a-f]\/[0-9a-f]{2}\/([^/]+)$/);
    if (thumb || orig) return redirect(url, await imagePath(env, url, (thumb ?? orig)![1]));

    const notFound = await env.ASSETS.fetch(new URL("/404", url));
    return new Response(notFound.body, { status: 404, headers: notFound.headers });
  },
} satisfies ExportedHandler<Env>;

/** 静的ファイルを取得し、Range ヘッダーがあれば 206 で該当範囲だけを返す */
async function serveWithRange(request: Request, env: Env): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete("Range");
  const asset = await env.ASSETS.fetch(new Request(request.url, { method: request.method, headers }));
  if (!asset.ok) return asset;

  const out = new Headers(asset.headers);
  out.set("Accept-Ranges", "bytes");
  const range = request.headers.get("Range")?.match(/^bytes=(\d*)-(\d*)$/);
  if (!range || (!range[1] && !range[2])) return new Response(asset.body, { status: asset.status, headers: out });

  // Content-Length が付いていなければ読み込んでサイズを得る (静的ファイルは 1 つ 25MiB まで)
  let body: ReadableStream<Uint8Array> | null = asset.body;
  let size = Number(asset.headers.get("Content-Length") ?? NaN);
  if (!Number.isFinite(size) || size <= 0) {
    const buf = new Uint8Array(await asset.arrayBuffer());
    size = buf.byteLength;
    body = new Blob([buf]).stream();
  }

  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end || start >= size) {
    await body?.cancel();
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  out.set("Content-Range", `bytes ${start}-${end}/${size}`);
  out.set("Content-Length", String(end - start + 1));
  out.delete("Content-Encoding");
  if (request.method === "HEAD" || !body) return new Response(null, { status: 206, headers: out });
  // 長さを明示しないとストリームの応答は chunked になり Content-Length が付かないため、長さ固定のストリームを使う
  const fixed = new FixedLengthStream(end - start + 1);
  sliceStream(body, start, end).pipeTo(fixed.writable).catch(() => {});
  return new Response(fixed.readable, { status: 206, headers: out });
}

/** ストリームから start〜end バイト目 (両端を含む) だけを取り出す。end を過ぎたら読み込みをやめる */
function sliceStream(body: ReadableStream<Uint8Array>, start: number, end: number): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  let pos = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return controller.close();
        const chunkStart = pos;
        pos += value.byteLength;
        if (pos <= start) continue;
        controller.enqueue(value.subarray(Math.max(0, start - chunkStart), Math.min(value.byteLength, end + 1 - chunkStart)));
        if (pos > end) {
          await reader.cancel();
          return controller.close();
        }
        return;
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
}
