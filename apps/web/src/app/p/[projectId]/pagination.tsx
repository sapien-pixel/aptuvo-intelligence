import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/** Rows per page on the Users and Sessions lists. */
export const PAGE_SIZE = 25;

/** ClickHouse reads OFFSET as UInt32. */
const MAX_OFFSET = 2 ** 32 - 1;

/** The `offset` URL param: a non-negative whole number of pages (rounded down), else 0. */
export function parseOffset(raw: Record<string, string | string[] | undefined>): number {
  const v = Array.isArray(raw.offset) ? raw.offset[0] : raw.offset;
  if (!v || !/^\d+$/.test(v)) return 0;
  const n = Number(v);
  return n <= MAX_OFFSET ? Math.floor(n / PAGE_SIZE) * PAGE_SIZE : 0;
}

/** Previous/next hrefs for the page at `offset`; `query` is the filter query to keep. */
export function pageLinks(query: string, offset: number, hasMore: boolean): { previous: string | null; next: string | null } {
  const at = (o: number) => `?${query}${o > 0 ? `&offset=${o}` : ""}`;
  return {
    previous: offset > 0 ? at(Math.max(0, offset - PAGE_SIZE)) : null,
    next: hasMore ? at(offset + PAGE_SIZE) : null,
  };
}

/** "1–25 of many · ‹ ›" with previous/next links. Renders nothing when everything fits on one page. */
export function Pager({ query, offset, shown, hasMore }: { query: string; offset: number; shown: number; hasMore: boolean }) {
  const { previous, next } = pageLinks(query, offset, hasMore);
  if (!previous && !next) return null;
  const arrow = "inline-flex size-7 items-center justify-center rounded-md border border-border outline-none focus-visible:ring-2 focus-visible:ring-accent";
  return (
    <nav aria-label="Pages" className="mt-3 flex items-center justify-end gap-3 text-xs tabular-nums text-text-muted">
      <span>
        {offset + 1}–{offset + shown}
        {hasMore && " of many"}
      </span>
      {previous ? (
        <Link href={previous} aria-label={`Previous ${PAGE_SIZE}`} className={cn(arrow, "text-text hover:bg-panel-hover")}>
          <ChevronLeft className="size-4" aria-hidden />
        </Link>
      ) : (
        <span aria-hidden className={cn(arrow, "text-text-muted")}>
          <ChevronLeft className="size-4" />
        </span>
      )}
      {next ? (
        <Link href={next} aria-label={`Next ${PAGE_SIZE}`} className={cn(arrow, "text-text hover:bg-panel-hover")}>
          <ChevronRight className="size-4" aria-hidden />
        </Link>
      ) : (
        <span aria-hidden className={cn(arrow, "text-text-muted")}>
          <ChevronRight className="size-4" />
        </span>
      )}
    </nav>
  );
}
