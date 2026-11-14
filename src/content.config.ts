import { defineCollection } from "astro:content";
import { glob } from "astro/loaders";
import { z } from "astro/zod";

const wiki = defineCollection({
  // id はファイル名 (content/wiki からの相対パス) をそのまま使う
  loader: glob({ pattern: "**/*.md", base: "./content/wiki", generateId: ({ entry }) => entry }),
  schema: z.object({
    /** 記事名。省略時はファイル名 (拡張子なし、_ は空白扱い) */
    title: z.string().optional(),
    /** 別名。MediaWiki のリダイレクトに相当し、/wiki/別名 から転送される */
    aliases: z.array(z.string()).optional(),
    /** 目次の表示。省略時は見出しが 4 つ以上あれば表示 */
    toc: z.boolean().optional(),
  }),
});

export const collections = { wiki };
