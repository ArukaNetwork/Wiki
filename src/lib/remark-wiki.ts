// MediaWiki 風の記法を Markdown の中で使えるようにする remark プラグイン。
//   [[記事名]] / [[記事名|表示名]] / [[記事名#節]] / [[#節]]
//   [[ファイル:画像.png|サムネイル|300px|説明]]   (File: / 画像: も可)
//   [[:ファイル:画像.png]]                         (画像そのものへのリンク)
// 存在しない記事へのリンクは class="new" (赤リンク) になる。
import fs from "node:fs";
import path from "node:path";
import type { VFile } from "vfile";
import { visit, SKIP } from "unist-util-visit";
import type { Root, PhrasingContent, Text } from "mdast";
import {
  CONTENT_DIR,
  isFileLink,
  loadIndex,
  resolveImage,
  resolveLink,
  slugifyHeading,
  stripFileNamespace,
  VIDEO_EXT_RE,
  type WikiIndex,
} from "./wiki";

const THUMB_WIDTH = 220;
const LINK_RE = /\[\[([^\[\]]+?)\]\]/g;

export default function remarkWiki() {
  return (tree: Root, file: VFile) => {
    // 記事数が少ないので文書ごとに索引を作り直す (dev 中の記事追加にも追従できる)
    const index = loadIndex();
    // 記事フォルダ (画像を探す最初の場所)
    const rel = file.path ? path.relative(CONTENT_DIR, file.path) : "";
    const pageDir = rel && !rel.startsWith("..") && path.dirname(rel) !== "." ? path.dirname(rel) : null;
    const ctx: Ctx = { index, pageDir };
    joinSplitLinks(tree, ctx);
    visit(tree, "text", (node: Text, i, parent) => {
      if (!parent || i === undefined || parent.type === "link") return;
      if (!node.value.includes("[[")) return;
      const out: PhrasingContent[] = [];
      let last = 0;
      for (const m of node.value.matchAll(LINK_RE)) {
        if (m.index! > last) out.push({ type: "text", value: node.value.slice(last, m.index) });
        out.push(convert(m[1], ctx));
        last = m.index! + m[0].length;
      }
      if (out.length === 0) return;
      if (last < node.value.length) out.push({ type: "text", value: node.value.slice(last) });
      parent.children.splice(i, 1, ...out);
      return [SKIP, i + out.length];
    });
  };
}

/**
 * [[記事名|<u>表示名</u>]] のように表示名に HTML を含むと、Markdown の解析で
 * text / html / text に分割される。それらをつなぎ直して 1 つのリンクにする。
 */
function joinSplitLinks(tree: Root, ctx: Ctx) {
  visit(tree, (node) => {
    if (!("children" in node) || node.type === "link") return;
    const ch = node.children as PhrasingContent[];
    for (let i = 0; i < ch.length; i++) {
      const start = ch[i];
      if (start.type !== "text") continue;
      const open = start.value.lastIndexOf("[[");
      if (open < 0 || start.value.indexOf("]]", open) >= 0) continue;
      const head = start.value.slice(open + 2);
      const bar = head.indexOf("|");
      if (bar < 0) continue;
      let end = -1;
      for (let j = i + 1; j < ch.length; j++) {
        const n = ch[j];
        if (n.type === "text" && n.value.includes("]]")) {
          end = j;
          break;
        }
        if (n.type !== "html" && n.type !== "text") break;
      }
      if (end < 0) continue;
      const last = ch[end] as Text;
      const close = last.value.indexOf("]]");
      const target = head.slice(0, bar);
      if (isFileLink(target)) continue;
      const labelHtml = [
        esc(head.slice(bar + 1)),
        ...ch.slice(i + 1, end).map((n) => (n.type === "html" ? n.value : esc((n as Text).value))),
        esc(last.value.slice(0, close)),
      ].join("");
      const linkNode = convert(target, ctx, [{ type: "html", value: labelHtml }]);
      const replacement: PhrasingContent[] = [];
      if (open > 0) replacement.push({ type: "text", value: start.value.slice(0, open) });
      replacement.push(linkNode);
      if (close + 2 < last.value.length) replacement.push({ type: "text", value: last.value.slice(close + 2) });
      ch.splice(i, end - i + 1, ...replacement);
    }
  });
}

interface Ctx {
  index: WikiIndex;
  pageDir: string | null;
}

function convert(inner: string, ctx: Ctx, labelNodes?: PhrasingContent[]): PhrasingContent {
  const { index } = ctx;
  const [rawTarget, ...rest] = inner.split("|");
  const target = rawTarget.trim();

  if (isFileLink(target)) {
    // 先頭が ":" のときは画像を埋め込まず、画像へのリンクにする
    if (target.startsWith(":")) {
      const name = stripFileNamespace(target);
      const img = resolveImage(index, name, ctx.pageDir);
      const label = rest.join("|") || target.slice(1);
      return img ? link(img.url, label) : redLink("/images/" + encodeURIComponent(name), label);
    }
    return { type: "html", value: renderImage(stripFileNamespace(target), rest, ctx) };
  }

  const text = rest.length ? rest.join("|") : target.replace(/^:/, "");
  if (target.startsWith("#")) return link("#" + slugifyHeading(target.slice(1)), labelNodes ?? text.replace(/^#/, ""));
  const label = labelNodes ?? text;
  const r = resolveLink(index, target.replace(/^:/, ""));
  return r.exists ? link(r.href, label, r.title) : redLink(r.href, label, `${r.title} (存在しないページ)`);
}

type Label = string | PhrasingContent[];
const labelChildren = (label: Label): PhrasingContent[] =>
  typeof label === "string" ? [{ type: "text", value: label }] : label;

function link(url: string, label: Label, title?: string): PhrasingContent {
  return { type: "link", url, title: title ?? null, children: labelChildren(label) as never };
}

function redLink(url: string, label: Label, title?: string): PhrasingContent {
  return {
    type: "link",
    url,
    title: title ?? null,
    children: labelChildren(label) as never,
    data: { hProperties: { className: ["new"] } },
  };
}

// ---- 画像・動画 ----

const ALIGN: Record<string, string> = {
  なし: "none", none: "none",
  左: "left", left: "left",
  右: "right", right: "right",
  中央: "center", center: "center", centre: "center",
};
const THUMB = new Set(["サムネイル", "サムネ", "thumb", "thumbnail", "mini"]);
const FRAME = new Set(["フレーム", "枠付き", "frame", "framed", "enframed"]);
const FRAMELESS = new Set(["フレームなし", "frameless"]);
const BORDER = new Set(["境界", "border"]);
// 動画用
const LOOP = new Set(["ループ", "loop"]);
const MUTED = new Set(["ミュート", "消音", "muted"]);
const AUTOPLAY = new Set(["自動再生", "autoplay"]);
/** サムネイル・フレームなしで大きさを指定しなかったときの動画の幅 */
const VIDEO_THUMB_WIDTH = 360;

interface ImageOptions {
  type?: "thumb" | "frame" | "frameless";
  align?: string;
  width?: number;
  height?: number;
  alt?: string;
  link?: string;
  border?: boolean;
  caption?: string;
  loop?: boolean;
  muted?: boolean;
  autoplay?: boolean;
}

function parseOptions(opts: string[]): ImageOptions {
  const o: ImageOptions = {};
  for (const raw of opts) {
    const v = raw.trim();
    if (THUMB.has(v)) o.type = "thumb";
    else if (FRAME.has(v)) o.type = "frame";
    else if (FRAMELESS.has(v)) o.type = "frameless";
    else if (BORDER.has(v)) o.border = true;
    else if (LOOP.has(v)) o.loop = true;
    else if (MUTED.has(v)) o.muted = true;
    else if (AUTOPLAY.has(v)) o.autoplay = true;
    else if (ALIGN[v]) o.align = ALIGN[v];
    else if (/^(\d*)(?:x(\d+))?\s*(px|ピクセル)$/.test(v)) {
      const [, w, h] = v.match(/^(\d*)(?:x(\d+))?/)!;
      if (w) o.width = Number(w);
      if (h) o.height = Number(h);
    } else if (/^(alt|代替文)=/.test(v)) o.alt = v.replace(/^[^=]+=/, "");
    else if (/^(link|リンク)=/.test(v)) o.link = v.replace(/^[^=]+=/, "");
    else if (v) o.caption = v; // 最後に出てきた解釈できない値を説明文とする (MediaWiki と同じ)
  }
  return o;
}

/** PNG / GIF / JPEG のヘッダから縦横の画素数を読む */
function imageSize(file: string): { w: number; h: number } | undefined {
  try {
    const buf = fs.readFileSync(file);
    if (buf.toString("ascii", 1, 4) === "PNG") return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.toString("ascii", 0, 3) === "GIF") return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let p = 2;
      while (p < buf.length) {
        const marker = buf[p + 1];
        const len = buf.readUInt16BE(p + 2);
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { w: buf.readUInt16BE(p + 7), h: buf.readUInt16BE(p + 5) };
        }
        p += 2 + len;
      }
    }
  } catch {}
  return undefined;
}

const sizeCache = new Map<string, { w: number; h: number } | undefined>();

function renderImage(name: string, opts: string[], ctx: Ctx): string {
  const { index } = ctx;
  const o = parseOptions(opts);
  const image = resolveImage(index, name, ctx.pageDir);
  if (!image) {
    const label = esc(o.caption ?? `ファイル:${name}`);
    return `<a class="new" href="/images/${esc(encodeURIComponent(name))}" title="${esc(name)} (存在しないファイル)">${label}</a>`;
  }
  const src = image.url;
  if (VIDEO_EXT_RE.test(image.name)) return renderVideo(src, o);
  // 同じパスでも中身が差し替わることがあるので、更新日時もキーに含める
  const key = `${image.fsPath}:${fs.statSync(image.fsPath).mtimeMs}`;
  if (!sizeCache.has(key)) sizeCache.set(key, imageSize(image.fsPath));
  const natural = sizeCache.get(key);

  // MediaWiki と同じく、縮小はするが拡大はしない
  let boxW = o.width;
  if (!boxW && !o.height && (o.type === "thumb" || o.type === "frameless")) boxW = THUMB_WIDTH;
  if (o.type === "frame") boxW = undefined;
  let size = "";
  if (natural) {
    const scale = Math.min(1, boxW ? boxW / natural.w : 1, o.height ? o.height / natural.h : 1);
    size = ` width="${Math.round(natural.w * scale)}" height="${Math.round(natural.h * scale)}"`;
  } else if (boxW) {
    size = ` width="${boxW}"`;
  }

  const showCaption = (o.type === "thumb" || o.type === "frame") && o.caption;
  const alt = o.alt ?? o.caption ?? "";
  let href: string | undefined = src;
  if (o.link !== undefined) {
    if (o.link === "") href = undefined;
    else if (/^(https?:)?\/\//.test(o.link)) href = o.link;
    else href = resolveLink(index, o.link).href;
  }
  const img = `<img src="${src}" alt="${esc(alt)}"${size} loading="lazy" decoding="async">`;
  const body = href ? `<a href="${esc(href)}" class="image"${o.caption && !showCaption ? ` title="${esc(o.caption)}"` : ""}>${img}</a>` : img;

  return wrap(body, o, Boolean(showCaption));
}

/** 動画: 再生コントロール付きで表示する。自動再生はブラウザの制約により消音が必須 */
function renderVideo(src: string, o: ImageOptions): string {
  let width = o.width;
  if (!width && (o.type === "thumb" || o.type === "frameless")) width = VIDEO_THUMB_WIDTH;
  const attrs = [`src="${src}"`, "controls", 'preload="metadata"', "playsinline"];
  if (width) attrs.push(`width="${width}"`);
  if (o.height) attrs.push(`style="max-height:${o.height}px"`);
  if (o.loop) attrs.push("loop");
  if (o.muted || o.autoplay) attrs.push("muted");
  if (o.autoplay) attrs.push("autoplay");
  const label = o.alt ?? o.caption;
  if (label) attrs.push(`aria-label="${esc(label)}"`);
  const video = `<video ${attrs.join(" ")}><a href="${src}">動画をダウンロード</a></video>`;
  return wrap(video, o, (o.type === "thumb" || o.type === "frame") && Boolean(o.caption));
}

/** 配置・枠・説明文のための外枠 */
function wrap(body: string, o: ImageOptions, showCaption: boolean): string {
  const classes = ["wiki-img"];
  if (o.type) classes.push(`wiki-img-${o.type}`);
  const align = o.align ?? (o.type === "thumb" || o.type === "frame" ? "right" : undefined);
  if (align) classes.push(`wiki-img-${align}`);
  if (o.border) classes.push("wiki-img-border");
  const caption = showCaption ? `<span class="wiki-img-caption">${esc(o.caption!)}</span>` : "";
  return `<span class="${classes.join(" ")}">${body}${caption}</span>`;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
