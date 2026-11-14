import { defineConfig } from "astro/config";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkWiki from "./src/lib/remark-wiki";
import wikiAssets from "./src/integrations/wiki-assets";

export default defineConfig({
  // /wiki/記事名 を /wiki/記事名.html として出力し、末尾スラッシュなしの URL を保つ
  build: { format: "file" },
  trailingSlash: "never",
  markdown: {
    remarkPlugins: [remarkCjkFriendly, remarkWiki],
  },
  integrations: [wikiAssets()],
});
