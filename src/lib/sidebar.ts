import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { loadIndex, resolveLink } from "./wiki";

export interface SidebarLink {
  label: string;
  href: string;
  external: boolean;
  missing: boolean;
}
export interface SidebarSection {
  heading: string;
  items: SidebarLink[];
}

interface RawSection {
  heading: string;
  items: { label?: string; page?: string; href?: string }[];
}

export function loadSidebar(): SidebarSection[] {
  const file = path.resolve("content/sidebar.yaml");
  if (!fs.existsSync(file)) return [];
  const raw = (parseYaml(fs.readFileSync(file, "utf8")) ?? []) as RawSection[];
  const index = loadIndex();
  return raw.map((s) => ({
    heading: s.heading,
    items: (s.items ?? []).map((item) => {
      if (item.page) {
        const r = resolveLink(index, item.page);
        return { label: item.label ?? item.page, href: r.href, external: false, missing: !r.exists };
      }
      return { label: item.label ?? item.href ?? "", href: item.href ?? "#", external: true, missing: false };
    }),
  }));
}
