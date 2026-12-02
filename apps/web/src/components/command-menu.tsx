"use client";

import { Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { setThemeCookie } from "@/lib/theme";
import { type CommandItem, sessionIdFromQuery } from "./command-items";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem as Row, CommandList } from "./ui/command";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";

const noopSubscribe = () => () => {};
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

const GROUPS: CommandItem["group"][] = ["Session", "Pages", "Projects", "Intents", "Theme"];

/** The sidebar "Search ⌘K" button plus the palette it opens (also on ⌘K / Ctrl-K). */
export function CommandMenu({ items, base }: { items: CommandItem[]; base: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // Server snapshot is Mac so hydration matches; the client snapshot corrects it after mount.
  const mac = useSyncExternalStore(noopSubscribe, isMac, () => true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const session = sessionIdFromQuery(query, base);
  const all = session ? [session, ...items] : items;

  function run(item: CommandItem) {
    setOpen(false);
    setQuery("");
    if (item.action === "toggle-theme") {
      setThemeCookie(document.documentElement.classList.contains("dark") ? "light" : "dark");
    } else if (item.href) {
      router.push(item.href);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-8 w-full items-center gap-2 rounded-md border border-border px-2 text-[13px] text-text-muted outline-none transition-colors hover:bg-panel-hover hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Search className="size-4" aria-hidden />
        <span className="flex-1 text-left">Search</span>
        <kbd className="font-sans text-[11px]">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setQuery("");
        }}
      >
        <DialogContent className="p-0">
          <DialogTitle className="sr-only">Command menu</DialogTitle>
          <DialogDescription className="sr-only">Jump to a page, project or intent, or paste a session id.</DialogDescription>
          <Command loop>
            <CommandInput placeholder="Search or paste a session id…" value={query} onValueChange={setQuery} />
            <CommandList>
              <CommandEmpty>No results.</CommandEmpty>
              {GROUPS.map((g) => {
                const rows = all.filter((i) => i.group === g);
                if (rows.length === 0) return null;
                return (
                  <CommandGroup key={g} heading={g}>
                    {rows.map((i) => (
                      <Row key={i.id} value={`${i.id} ${i.label}`} forceMount={i.group === "Session" || undefined} onSelect={() => run(i)}>
                        {i.label}
                      </Row>
                    ))}
                  </CommandGroup>
                );
              })}
            </CommandList>
          </Command>
        </DialogContent>
      </Dialog>
    </>
  );
}
