export type CommandItem = {
  id: string;
  group: "Pages" | "Projects" | "Intents" | "Theme" | "Session";
  label: string;
  href?: string;
  action?: "toggle-theme";
};

export const PAGES = [
  ["", "Home"],
  ["overview", "Overview"],
  ["intents", "Intents"],
  ["funnels", "Funnels"],
  ["retention", "Retention"],
  ["conversions", "Conversions"],
  ["users", "Users"],
  ["sessions", "Sessions"],
  ["setup", "Setup"],
] as const;

export function commandItems(input: {
  base: string;
  projects: { id: string; name: string; isSample: boolean }[];
  intents: { id: string; label: string }[];
}): CommandItem[] {
  const { base } = input;
  return [
    ...PAGES.map(([path, label]): CommandItem => ({
      id: `page:${path || "home"}`,
      group: "Pages",
      label,
      href: path ? `${base}/${path}` : base,
    })),
    ...input.projects.map((p): CommandItem => ({
      id: `project:${p.id}`,
      group: "Projects",
      label: p.isSample ? `${p.name} (sample)` : p.name,
      href: `/p/${encodeURIComponent(p.id)}`,
    })),
    ...input.intents.map((i): CommandItem => ({
      id: `intent:${i.id}`,
      group: "Intents",
      label: i.label,
      href: `${base}/sessions?intent=${encodeURIComponent(i.id)}`,
    })),
    { id: "theme:toggle", group: "Theme", label: "Toggle theme", action: "toggle-theme" },
  ];
}

/** A session id is 16 lowercase hex characters (see server/sessions/queries.ts). */
const SESSION_ID = /^[0-9a-f]{16}$/;

export function sessionIdFromQuery(q: string, base: string): CommandItem | null {
  const id = q.trim().toLowerCase();
  if (!SESSION_ID.test(id)) return null;
  return {
    id: `session:${id}`,
    group: "Session",
    label: `Open session ${id}`,
    href: `${base}/sessions/${encodeURIComponent(id)}`,
  };
}
