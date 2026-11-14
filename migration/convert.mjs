#!/usr/bin/env node
// MediaWiki から取得した wikitext (migration/raw/pages.json) を content/wiki/ に変換する。
//   画像を使う記事 → content/wiki/<記事>/index.md + 画像 (記事フォルダ)
//   画像を使わない記事 → content/wiki/<記事>.md
//   どの記事にも使われていない画像 → public/images/ (共通画像)
//
//   node migration/convert.mjs          … 既存ファイルは上書きしない
//   node migration/convert.mjs --force  … 既存ファイルも上書きする
// [[リンク]] と [[ファイル:...]] は remark-wiki プラグインが解釈するので、そのまま残す。
import fs from "node:fs";
import path from "node:path";
import { stringify } from "yaml";

const RAW = "migration/raw";
const OUT = "content/wiki";
const IMG_OUT = "public/images";
const FORCE = process.argv.includes("--force");

/** 移行対象の名前空間 (0: 標準, 4: プロジェクト) */
const NAMESPACES = new Set([0, 4]);
/** 移行しないページ */
const SKIP = new Set(["Index.php?title=カテゴリ:サーバー"]);

const REDIRECT_RE = /^\s*#(?:転送|REDIRECT)\s*\[\[([^\]|#]+)[^\]]*\]\]/i;
const MAGIC_RE =
  /__(NOTOC|FORCETOC|TOC|NOEDITSECTION|INDEX|NOINDEX|NEWSECTIONLINK|NONEWSECTIONLINK|NOGALLERY|HIDDENCAT|目次非表示|目次強制|目次|節編集無効|インデックス|インデックス拒否)__/g;
/** Markdown にそのまま残す HTML タグ。それ以外の <...> は文字として表示されるようエスケープする */
const ALLOWED_TAGS = new Set(["br", "span", "u", "big", "small", "s", "del", "ins", "sub", "sup", "b", "i", "em", "strong", "div", "center", "abbr", "kbd", "mark"]);

const warnings = [];
const warn = (title, msg) => warnings.push(`${title}: ${msg}`);

// ---------------------------------------------------------------- main

const pages = JSON.parse(fs.readFileSync(path.join(RAW, "pages.json"), "utf8"));
const normalize = (t) => {
  const s = t.replace(/_/g, " ").replace(/\s+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const aliases = new Map();
for (const p of pages) {
  if (!NAMESPACES.has(p.ns) || SKIP.has(p.title)) continue;
  const m = p.content.match(REDIRECT_RE);
  if (m) {
    const target = normalize(m[1]);
    aliases.set(target, [...(aliases.get(target) ?? []), p.title]);
  }
}

// 元データの画像: 正規化した名前 → ファイル名
const rawImages = new Map(fs.readdirSync(path.join(RAW, "images")).map((f) => [normalize(f), f]));
/** どの記事でも使われていない画像 (共通画像として public/images に置く) */
const unusedImages = new Set(rawImages.values());

fs.mkdirSync(OUT, { recursive: true });
let written = 0;
let skipped = 0;
let bundleImages = 0;
for (const p of pages) {
  if (!NAMESPACES.has(p.ns) || SKIP.has(p.title) || REDIRECT_RE.test(p.content)) continue;
  const { body, toc } = convertPage(p.content, p.title);
  const fm = { title: p.title };
  if (aliases.has(p.title)) fm.aliases = aliases.get(p.title);
  if (toc !== undefined) fm.toc = toc;

  // 画像を使う記事は記事フォルダ (content/wiki/<記事>/index.md + 画像) にする
  const used = [...new Set(referencedImages(body).map((n) => rawImages.get(normalize(n))).filter(Boolean))];
  for (const n of referencedImages(body)) if (!rawImages.has(normalize(n))) warn(p.title, `画像が見つかりません: ${n}`);
  const stem = fileStem(p.title);
  const flatFile = path.join(OUT, stem + ".md");
  const bundleDir = path.join(OUT, stem);
  const file = used.length ? path.join(bundleDir, "index.md") : flatFile;
  for (const f of used) unusedImages.delete(f);

  if ((fs.existsSync(flatFile) || fs.existsSync(bundleDir)) && !FORCE) {
    skipped++;
    continue;
  }
  // 形式が変わる場合 (単体ファイル ⇔ 記事フォルダ) は古い方を消す
  if (used.length) fs.rmSync(flatFile, { force: true });
  else fs.rmSync(bundleDir, { recursive: true, force: true });

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `---\n${stringify(fm).trimEnd()}\n---\n\n${body}\n`);
  for (const f of used) {
    fs.copyFileSync(path.join(RAW, "images", f), path.join(bundleDir, f));
    bundleImages++;
  }
  written++;
}
for (const [target, from] of aliases) {
  if (!pages.some((p) => normalize(p.title) === target)) warn(from.join(","), `転送先 "${target}" が存在しません`);
}

// どの記事でも使われていない画像は共通画像として残す
fs.mkdirSync(IMG_OUT, { recursive: true });
for (const f of unusedImages) {
  const dest = path.join(IMG_OUT, f);
  if (!fs.existsSync(dest)) fs.copyFileSync(path.join(RAW, "images", f), dest);
}
// 記事フォルダへ移した画像が public/images に残っていれば消す (元データと同一のものだけ)
for (const f of rawImages.values()) {
  const dest = path.join(IMG_OUT, f);
  if (!unusedImages.has(f) && fs.existsSync(dest) && sameFile(dest, path.join(RAW, "images", f))) fs.rmSync(dest);
}

console.log(`記事: ${written} 件を書き出し${skipped ? `、${skipped} 件は既存のため省略 (--force で上書き)` : ""}`);
console.log(`画像: 記事フォルダへ ${bundleImages} 件、共通画像 (public/images) に ${unusedImages.size} 件`);
if (unusedImages.size) console.log(`  どの記事にも使われていない画像: ${[...unusedImages].join(", ")}`);
if (warnings.length) {
  console.log(`\n要確認 (${warnings.length} 件):`);
  for (const w of warnings) console.log("  - " + w);
}

// ---------------------------------------------------------------- 変換本体

function fileStem(title) {
  return title.replace(/ /g, "_").replace(/[:\\/?*"<>|]/g, "_");
}

/** 変換後の本文から [[ファイル:名前|...]] の画像名を集める (表の中の \| にも対応) */
function referencedImages(body) {
  const names = [];
  for (const m of body.matchAll(/\[\[:?(?:ファイル|File|画像|Image)\s*:([^\]]+?)\]\]/gi)) {
    names.push(m[1].split(/\\?\|/)[0].trim());
  }
  return names;
}

function sameFile(a, b) {
  const x = fs.readFileSync(a);
  const y = fs.readFileSync(b);
  return x.equals(y);
}

function convertPage(src, title) {
  let text = src.replace(/\r\n/g, "\n");
  let toc;
  text = text.replace(MAGIC_RE, (_, w) => {
    if (["NOTOC", "目次非表示"].includes(w)) toc = false;
    if (["FORCETOC", "TOC", "目次強制", "目次"].includes(w)) toc = true;
    return "";
  });

  const store = [];
  const hold = (md) => `\u0000${store.push(md) - 1}\u0000`;
  text = protectCode(text, hold);
  text = convertTemplates(text, title);
  // 行の途中にある <blockquote> を独立したブロックにする
  text = text.replace(/(\S)[ \t]*<blockquote>/gi, "$1\n<blockquote>").replace(/<\/blockquote>[ \t]*(\S)/gi, "</blockquote>\n$1");
  // 誤って作られた [[index.php?title=...]] のようなリンクは消す
  text = text.replace(/\[\[\s*index\.php\?[^\]]*\]\]/gi, (m) => {
    warn(title, `壊れたリンクを削除: ${m}`);
    return "";
  });

  const restore = (s) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => store[Number(i)]);
  let body = restore(convertBlocks(text.split("\n"), title, restore).join("\n"));
  body = body.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  return { body, toc };
}

/** <nowiki> / <code> / <pre> の中身は記法として解釈させないため、先に退避しておく */
function protectCode(text, hold) {
  text = text.replace(/<pre>([\s\S]*?)<\/pre>/gi, (_, c) => hold("\n```\n" + decodeEntities(c).replace(/^\n|\n$/g, "") + "\n```\n"));
  text = text.replace(/<code>([\s\S]*?)<\/code>/gi, (_, c) => hold(codeSpan(decodeEntities(c.replace(/<\/?nowiki>/g, "")))));
  text = text.replace(/<nowiki>([\s\S]*?)<\/nowiki>/gi, (_, c) => hold(codeSpan(decodeEntities(c))));
  return text;
}

function codeSpan(s) {
  const ticks = s.includes("`") ? "``" : "`";
  const pad = s.startsWith("`") || s.endsWith("`") ? " " : "";
  return ticks + pad + s + pad + ticks;
}

function decodeEntities(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

function convertTemplates(text, title) {
  // {{item|名前|表示名}}: アイコン画像 + リンク
  text = text.replace(/\{\{\s*[Ii]tem\s*\|([^{}]*)\}\}/g, (_, args) => {
    const pos = [];
    const named = {};
    for (const a of args.split("|")) {
      const m = a.match(/^\s*([a-z]+)\s*=(.*)$/);
      if (m) named[m[1]] = m[2].trim();
      else pos.push(a.trim());
    }
    const name = pos[0];
    const image = named.image ?? `${name}.${named.ext ?? "png"}`;
    const link = named.link ?? name;
    const label = pos[1] ?? name;
    const size = named.size ? `|${named.size}` : "";
    return `[[ファイル:${image}${size}|link=${link}]][[${link}${label === link ? "" : "|" + label}]]`;
  });
  for (const m of text.matchAll(/\{\{[^{}]*\}\}/g)) warn(title, `未対応のテンプレート ${m[0].slice(0, 60)}`);
  return text;
}

function convertBlocks(lines, title, restore) {
  const out = [];
  let prev = "blank"; // 直前に出力したブロックの種類
  const emit = (kind, ...ls) => {
    // 種類が変わるところには空行を入れる (Markdown の遅延継続行やリストの連結を防ぐ)
    if (prev !== "blank" && (kind !== prev || kind === "heading" || kind === "block")) out.push("");
    out.push(...ls);
    prev = kind;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();

    if (t === "") {
      if (prev !== "blank") out.push("");
      prev = "blank";
      continue;
    }

    // 表
    if (t.startsWith("{|")) {
      const start = i;
      let depth = 0;
      for (; i < lines.length; i++) {
        if (lines[i].trim().startsWith("{|")) depth++;
        if (lines[i].trim().startsWith("|}") && --depth === 0) break;
      }
      emit("block", ...convertTable(lines.slice(start, i + 1), title, restore));
      continue;
    }

    // <blockquote> ... </blockquote>
    if (/^<blockquote>/i.test(t)) {
      const start = i;
      while (i < lines.length && !/<\/blockquote>/i.test(lines[i])) i++;
      const inner = lines.slice(start, i + 1).join("\n").replace(/<\/?blockquote>/gi, "").split("\n");
      const md = convertBlocks(inner, title, restore);
      emit("block", ...md.map((l) => (l ? "> " + l : ">")));
      continue;
    }

    // 行頭が空白の行 (整形済みテキスト)
    if (/^ \S/.test(line)) {
      // 空行をはさんで続く行頭空白の行も 1 つのブロックとして扱う
      const block = [];
      for (; i < lines.length; i++) {
        if (/^ \S/.test(lines[i])) block.push(lines[i].slice(1));
        else if (lines[i].trim() === "" && /^ \S/.test(lines[i + 1] ?? "")) block.push("");
        else break;
      }
      i--;
      if (block.some((l) => /<\w|'''|\[\[/.test(l))) {
        // 装飾付きの文章として書かれているものは引用ブロックにする。
        // 全体を囲む <big>…</big> は段落をまたげないので、行ごとに付け直す
        let wrap = (l) => l;
        const whole = block.join("\n").match(/^<(big|small)>([\s\S]*)<\/\1>$/);
        if (whole) {
          block.splice(0, block.length, ...whole[2].split("\n"));
          wrap = (l) => `<${whole[1]}>${l}</${whole[1]}>`;
        }
        emit(
          "block",
          ...block.map((l, k) => (l ? "> " + wrap(inline(l, title)) + (block[k + 1] ? "<br>" : "") : ">")),
        );
      } else {
        emit("block", "```", ...block.map(decodeEntities), "```");
      }
      continue;
    }

    // 見出し
    const h = t.match(/^(={1,6})\s*(.+?)\s*\1$/);
    if (h) {
      emit("heading", "#".repeat(h[1].length) + " " + inline(h[2], title));
      continue;
    }

    // 水平線
    if (/^-{4,}$/.test(t)) {
      emit("block", "***");
      continue;
    }

    // リスト
    const li = line.match(/^([*#:;]+)\s*(.*)$/);
    if (li) {
      emit("list", listItem(li[1], li[2], title));
      continue;
    }

    emit("text", escapeLineStart(inline(line, title)));
  }
  return out;
}

function listItem(markers, content, title) {
  let indent = "";
  for (const c of markers.slice(0, -1)) indent += c === "#" ? "   " : "  ";
  const last = markers.at(-1);
  if (last === ":" && markers.length === 1) return "> " + inline(content, title);
  if (last === ";") return indent + "- **" + inline(content, title) + "**";
  const marker = last === "#" ? "1. " : "- ";
  return indent + marker + inline(content, title);
}

/** Markdown で別の意味になる行頭を無効化する */
function escapeLineStart(s) {
  return s
    .replace(/^(\d+)([.)])(\s)/, "$1\\$2$3")
    .replace(/^([-+>])(\s|$)/, "\\$1$2")
    .replace(/^(#{1,6})(\s)/, "\\$1$2");
}

function inline(s, title) {
  // 外部リンク [URL 表示名]
  s = s.replace(/\[((?:https?:)?\/\/[^\s\]]+)(?:\s+([^\]]+))?\]/g, (_, url, label) => (label ? `[${label.trim()}](${url})` : `<${url}>`));
  // 太字・斜体
  s = s.replace(/'''''(.+?)'''''/g, "***$1***");
  s = s.replace(/'''(.+?)'''/g, "**$1**");
  s = s.replace(/''(.+?)''/g, "*$1*");
  if (/'''/.test(s)) {
    warn(title, `閉じていない太字: ${s.slice(0, 60)}`);
    s = s.replace(/'''(.*)$/, "**$1**");
  }
  // 許可していないタグ (<MCID> など) は文字として残す
  s = s.replace(/<(\/?)([^\s<>\/!]+)([^<>]*)>/g, (m, close, name) =>
    ALLOWED_TAGS.has(name.toLowerCase()) ? m : `&lt;${close}${name}${m.slice(1 + close.length + name.length, -1)}&gt;`,
  );
  // ~ が 2 つ以上あると取り消し線として解釈されうる
  if ((s.match(/~/g) ?? []).length >= 2) s = s.replace(/~/g, "\\~");
  return s;
}

function convertTable(lines, title, restore) {
  const rows = [];
  let row = null;
  let caption = "";
  for (const raw of lines.slice(1, -1)) {
    const t = raw.trim();
    if (t.startsWith("|+")) {
      caption = t.slice(2).trim();
      continue;
    }
    if (t.startsWith("|-")) {
      row = null;
      continue;
    }
    let cells;
    if (t.startsWith("!")) cells = t.slice(1).split(/!!|\|\|/).map((c) => ({ header: true, text: c }));
    else if (t.startsWith("|")) cells = t.slice(1).split("||").map((c) => ({ header: false, text: c }));
    else {
      // 前のセルの続き
      const last = row?.at(-1);
      if (last) last.text += "\n" + raw;
      else if (t) warn(title, `表の外の行: ${t.slice(0, 40)}`);
      continue;
    }
    for (const c of cells) {
      // style="..." | 内容 の属性部分を落とす
      const attr = c.text.match(/^\s*(?:[a-z-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s|]+)\s*)+\|(?!\|)([\s\S]*)$/i);
      if (attr) c.text = attr[1];
      if (/rowspan|colspan/i.test(c.text)) warn(title, "表に結合セルがあります (手で確認してください)");
    }
    if (!row) rows.push((row = []));
    row.push(...cells);
  }
  if (rows.length === 0) return [];

  const cell = (c, bodyRow) => {
    const parts = c.text.split("\n").map((l) => l.trim()).filter(Boolean);
    let md = parts
      .map((l) => {
        const li = l.match(/^([*#]+)\s*(.*)$/);
        return li ? "・" + inline(li[2], title) : inline(l, title);
      })
      .join("<br>");
    if (c.header && bodyRow && md) md = `**${md}**`;
    return restore(md).replace(/\|/g, "\\|");
  };
  const cols = Math.max(...rows.map((r) => r.length));
  const line = (cells) => "| " + Array.from({ length: cols }, (_, k) => cells[k] ?? "").join(" | ") + " |";
  const out = [];
  if (caption) out.push(`**${inline(caption, title)}**`, "");
  out.push(line(rows[0].map((c) => cell(c, false))));
  out.push(line(Array(cols).fill("---")));
  for (const r of rows.slice(1)) out.push(line(r.map((c) => cell(c, true))));
  return out;
}
