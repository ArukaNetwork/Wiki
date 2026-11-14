// 記事ファイルを直接読んで、タイトル・別名・リンク関係を求める。
// remark プラグイン (astro.config から読み込まれる) とページの両方で使うため、
// Astro の Content Collections に依存しない作りにしている。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parse as parseYaml } from "yaml";
import { slug } from "github-slugger";

export const CONTENT_DIR = path.resolve("content/wiki");
/** 複数の記事で使う共通画像・共通動画の置き場所 */
export const SHARED_IMAGE_DIR = path.resolve("public/images");
export const SHARED_VIDEO_DIR = path.resolve("public/videos");
/** 記事フォルダ内で [[ファイル:...]] から参照できる拡張子 (画像・動画) */
export const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg|mp4|webm)$/i;
/** 動画として扱う拡張子 */
export const VIDEO_EXT_RE = /\.(mp4|webm)$/i;

/** 「ファイル:」として扱う名前空間 (MediaWiki 互換) */
export const FILE_NAMESPACES = ["ファイル", "File", "画像", "Image"];
const FILE_NS_RE = new RegExp(`^(${FILE_NAMESPACES.join("|")})\\s*:`, "i");

export interface WikiPage {
  /** content/wiki からの相対パス */
  file: string;
  /** 記事フォルダ (content/wiki からの相対パス)。フォルダに入っていない記事は null */
  dir: string | null;
  title: string;
  aliases: string[];
  toc?: boolean;
  /** 本文中の [[リンク]] 先 (正規化済みタイトル、ファイルは除く) */
  links: string[];
}

/** MediaWiki と同じ規則でタイトルを正規化する: _ と空白を同一視し、先頭 1 文字を大文字にする */
export function normalizeTitle(raw: string): string {
  const t = raw.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** タイトル → URL パス (/wiki/タイトル)。空白は _ にする */
export function titleToPath(title: string): string {
  const slug = normalizeTitle(title).replace(/ /g, "_");
  // ":" は %3A のままにする (静的配信側が %3A 形式へ転送するため、最初からその形にしておく)
  return "/wiki/" + encodeURIComponent(slug).replace(/%2F/gi, "/");
}

/** タイトル → getStaticPaths の slug (エンコードしない) */
export function titleToSlug(title: string): string {
  return normalizeTitle(title).replace(/ /g, "_");
}

export function isFileLink(target: string): boolean {
  return FILE_NS_RE.test(target.replace(/^:/, ""));
}

export function stripFileNamespace(target: string): string {
  return target.replace(/^:/, "").replace(FILE_NS_RE, "").trim();
}

function splitFrontmatter(src: string): { data: Record<string, unknown>; body: string } {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, body: src };
  return { data: (parseYaml(m[1]) as Record<string, unknown>) ?? {}, body: src.slice(m[0].length) };
}

/** 本文から [[...]] のリンク先を抜き出す (コードブロック・インラインコードは除く) */
export function extractLinks(body: string): string[] {
  const text = body.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
  const out = new Set<string>();
  for (const m of text.matchAll(/\[\[([^\[\]]+?)\]\]/g)) {
    const target = m[1].split("|")[0].split("#")[0];
    if (!target.trim() || isFileLink(target)) continue;
    out.add(normalizeTitle(target));
  }
  return [...out];
}

export function listMarkdownFiles(dir = CONTENT_DIR): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .sort();
}

/** 記事ファイル 1 つを読む。title が無ければファイル名 (index.md ならフォルダ名) から決める */
export function readPage(file: string): WikiPage & { body: string } {
  const src = fs.readFileSync(path.join(CONTENT_DIR, file), "utf8");
  const { data, body } = splitFrontmatter(src);
  const base = path.basename(file, ".md");
  const dir = path.dirname(file) === "." ? null : path.dirname(file);
  const fallback = base === "index" && dir ? path.basename(dir) : base;
  return {
    file,
    dir,
    title: normalizeTitle(String(data.title ?? fallback)),
    aliases: Array.isArray(data.aliases) ? data.aliases.map((a) => normalizeTitle(String(a))) : [],
    toc: typeof data.toc === "boolean" ? data.toc : undefined,
    links: extractLinks(body),
    body,
  };
}

export interface WikiIndex {
  pages: WikiPage[];
  byTitle: Map<string, WikiPage>;
  /** 別名 → 本来のタイトル */
  aliasOf: Map<string, string>;
  /** タイトル → そのページへリンクしているページのタイトル */
  backlinks: Map<string, string[]>;
  /** 正規化したファイル名 → その名前の画像 (記事フォルダ・共通画像) */
  images: Map<string, WikiImage[]>;
}

export interface WikiImage {
  /** 公開 URL (/images/...) */
  url: string;
  /** 実ファイルの絶対パス */
  fsPath: string;
  /** 置かれている記事フォルダ。共通画像は null */
  dir: string | null;
  name: string;
}

/**
 * 公開 URL。記事フォルダの画像は /images/<フォルダ>/<ファイル>、共通画像は /images/<ファイル>。
 * 動画は /videos/ 以下に置く (Worker で Range リクエストに応答させるため。worker/index.ts 参照)
 */
export function imageUrl(dir: string | null, name: string): string {
  return publicPath(dir, name).split("/").map(encodeURIComponent).join("/");
}

/** dist からの相対パス (エンコードなし)。例: images/BoooomServer/a.png, videos/Foo/b.mp4 */
export function publicPath(dir: string | null, name: string): string {
  const top = VIDEO_EXT_RE.test(name) ? "videos" : "images";
  return [top, ...(dir ? dir.split(/[\\/]/) : []), name].join("/").replace(/^/, "/");
}

/** 記事フォルダに置かれた、記事以外のファイル (画像など) の一覧。ビルド時のコピーに使う */
export function listBundleAssets(): { dir: string; name: string }[] {
  const dirs = new Set(listMarkdownFiles().map((f) => path.dirname(f)).filter((d) => d !== "."));
  const out: { dir: string; name: string }[] = [];
  for (const dir of dirs) {
    for (const ent of fs.readdirSync(path.join(CONTENT_DIR, dir), { withFileTypes: true })) {
      if (ent.isFile() && !ent.name.endsWith(".md") && !ent.name.startsWith(".")) out.push({ dir, name: ent.name });
    }
  }
  return out;
}

function collectImages(): Map<string, WikiImage[]> {
  const images = new Map<string, WikiImage[]>();
  const add = (img: WikiImage) => {
    const key = normalizeTitle(img.name);
    images.set(key, [...(images.get(key) ?? []), img]);
  };
  for (const { dir, name } of listBundleAssets()) {
    if (IMAGE_EXT_RE.test(name)) add({ url: imageUrl(dir, name), fsPath: path.join(CONTENT_DIR, dir, name), dir, name });
  }
  for (const shared of [SHARED_IMAGE_DIR, SHARED_VIDEO_DIR]) {
    if (!fs.existsSync(shared)) continue;
    for (const ent of fs.readdirSync(shared, { withFileTypes: true })) {
      if (ent.isFile()) add({ url: imageUrl(null, ent.name), fsPath: path.join(shared, ent.name), dir: null, name: ent.name });
    }
  }
  return images;
}

/** 記事一式を読み込んで索引を作る。数十ページ規模なので毎回読み直しても問題ない */
export function loadIndex(): WikiIndex {
  const pages = listMarkdownFiles().map((f) => {
    const { body: _body, ...page } = readPage(f);
    return page;
  });
  const byTitle = new Map<string, WikiPage>();
  for (const p of pages) {
    if (byTitle.has(p.title)) {
      throw new Error(`タイトルが重複しています: "${p.title}" (${byTitle.get(p.title)!.file}, ${p.file})`);
    }
    byTitle.set(p.title, p);
  }
  const aliasOf = new Map<string, string>();
  for (const p of pages) {
    for (const a of p.aliases) {
      if (byTitle.has(a)) throw new Error(`別名 "${a}" (${p.file}) は既存の記事と同じ名前です`);
      aliasOf.set(a, p.title);
    }
  }
  const backlinks = new Map<string, string[]>();
  for (const p of pages) {
    for (const l of p.links) {
      const target = aliasOf.get(l) ?? l;
      if (target === p.title || !byTitle.has(target)) continue;
      const list = backlinks.get(target) ?? [];
      if (!list.includes(p.title)) list.push(p.title);
      backlinks.set(target, list);
    }
  }
  for (const list of backlinks.values()) list.sort((a, b) => a.localeCompare(b, "ja"));

  return { pages, byTitle, aliasOf, backlinks, images: collectImages() };
}

export interface ResolvedLink {
  exists: boolean;
  /** 別名を解決した後のタイトル */
  title: string;
  href: string;
}

export function resolveLink(index: WikiIndex, rawTarget: string): ResolvedLink {
  const [target, fragment] = rawTarget.split("#", 2);
  const hash = fragment ? "#" + slugifyHeading(fragment) : "";
  const t = normalizeTitle(target);
  const canonical = index.aliasOf.get(t) ?? t;
  const exists = index.byTitle.has(canonical) || canonical.startsWith("特別:");
  return { exists, title: canonical, href: titleToPath(canonical) + hash };
}

/**
 * 画像名から画像を探す。探す順番:
 *   1. 記事自身のフォルダ  2. 共通画像 (public/images)  3. 他の記事のフォルダ
 * "フォルダ/名前.png" の形なら、そのフォルダの画像を指す。
 */
export function resolveImage(index: WikiIndex, name: string, pageDir: string | null = null): WikiImage | undefined {
  const slash = name.lastIndexOf("/");
  if (slash >= 0) {
    const dir = name.slice(0, slash);
    return index.images.get(normalizeTitle(name.slice(slash + 1)))?.find((i) => i.dir === dir);
  }
  const candidates = index.images.get(normalizeTitle(name)) ?? [];
  return (
    candidates.find((i) => pageDir !== null && i.dir === pageDir) ??
    candidates.find((i) => i.dir === null) ??
    candidates[0]
  );
}

// Astro が見出しに付ける id と同じ規則 (github-slugger)
export function slugifyHeading(text: string): string {
  return slug(text.replace(/_/g, " ").trim());
}

/**
 * git の履歴から最終更新日時を得る。キーは content/wiki からの相対パスと、記事フォルダ ("dir:フォルダ")。
 * git が使えなければ空の Map。記事ごとの値は lastModifiedOf() で取り出す。
 */
export function loadLastModified(): Map<string, Date> {
  const result = new Map<string, Date>();
  try {
    const out = execFileSync(
      "git",
      ["log", "--format=%x00%cI", "--name-only", "--no-renames", "--", "content/wiki"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 },
    );
    const prefix = "content/wiki/";
    for (const chunk of out.split("\0").filter(Boolean)) {
      const [date, ...files] = chunk.split("\n").filter(Boolean);
      for (const f of files) {
        if (!f.startsWith(prefix)) continue;
        const rel = f.slice(prefix.length);
        // 新しい順に出るので最初の 1 件だけ採用
        if (!result.has(rel)) result.set(rel, new Date(date));
        const dir = path.posix.dirname(rel);
        if (dir !== "." && !result.has("dir:" + dir)) result.set("dir:" + dir, new Date(date));
      }
    }
  } catch {
    // git 管理外やビルド環境に git が無い場合は日付を出さない
  }
  return result;
}

/** 記事の最終更新日時。記事フォルダの場合は、画像を含むフォルダ内の最新の変更 */
export function lastModifiedOf(map: Map<string, Date>, page: WikiPage): Date | undefined {
  return page.dir ? (map.get("dir:" + page.dir) ?? map.get(page.file)) : map.get(page.file);
}
