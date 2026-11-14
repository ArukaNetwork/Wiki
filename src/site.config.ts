// サイト全体の設定。記事以外で変えたくなる値はここにまとめる。
export const site = {
  name: "ArukaNetwork Wiki",
  /** トップ (/) から転送する記事 */
  mainPage: "メインページ",
  logo: "/logo.svg",
  /**
   * 「編集」「履歴」リンクの生成に使う GitHub リポジトリ。
   * 例: "https://github.com/owner/repo"。空文字ならリンクを出さない。
   */
  repoUrl: "",
  branch: "main",
  /** フッターに出すリンク (記事タイトル) */
  footerPages: ["ArukaNetwork Wiki:プライバシー・ポリシー", "ArukaNetwork Wiki:免責事項"],
};

/** 特別ページ。MediaWiki と同じく /wiki/特別:〇〇 に置く */
export const special = {
  allPages: "特別:全ページ",
  recentChanges: "特別:最近の更新",
  random: "特別:おまかせ表示",
  search: "特別:検索",
};
