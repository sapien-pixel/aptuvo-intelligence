import Link from "next/link";
import { cloneElement, isValidElement } from "react";
import { cn } from "@/lib/utils";

type Align = "left" | "right";
const ALIGN: Record<Align, string> = { left: "text-left", right: "text-right" };

/** `compact` makes rows 28px (default 32px) for dense lists such as Sessions and Users. */
export function Table({
  className,
  compact = false,
  ...props
}: React.ComponentProps<"table"> & { compact?: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table
        className={cn(
          "w-full border-collapse text-[13px] tabular-nums",
          compact && "[&_td]:py-1 [&_th]:h-6 [&_th]:py-1 [&_tr]:h-7",
          className,
        )}
        {...props}
      />
    </div>
  );
}

export function Th({
  align = "left",
  className,
  ...props
}: React.ComponentProps<"th"> & { align?: Align }) {
  return (
    <th
      scope="col"
      className={cn(
        "h-8 border-b border-border px-3 text-[11px] font-medium uppercase tracking-wide text-text-muted",
        ALIGN[align],
        className,
      )}
      {...props}
    />
  );
}

/**
 * A table row. With `href`, the whole row is clickable through one real link in the first cell,
 * stretched over the row, so it is keyboard focusable and announced as a single link.
 */
export function Tr({
  href,
  className,
  children,
  ...props
}: React.ComponentProps<"tr"> & { href?: string }) {
  const cells = href ? linkFirstCell(children, href) : children;
  return (
    <tr
      className={cn(
        "relative h-8 border-b border-border last:border-b-0",
        href && "hover:bg-panel-hover has-[a:focus-visible]:bg-panel-hover",
        className,
      )}
      {...props}
    >
      {cells}
    </tr>
  );
}

function linkFirstCell(
  children: React.ReactNode,
  href: string,
): React.ReactNode {
  const items = Array.isArray(children) ? [...children] : [children];
  const i = items.findIndex(
    (c) => c !== null && c !== undefined && c !== false,
  );
  if (i < 0) return children;
  const first = items[i];
  const link = (content: React.ReactNode) => (
    <Link
      href={href}
      className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-accent"
    >
      {content}
    </Link>
  );
  // Wrap the first cell's content in the link, keeping the cell's own props.
  if (isValidElement<{ children?: React.ReactNode }>(first)) {
    const {
      children: inner,
      truncate,
      title,
    } = first.props as {
      children?: React.ReactNode;
      truncate?: boolean;
      title?: string;
    };
    // Td derives its truncation title from string children; the link wrap hides them, so pass it on.
    const keepTitle =
      title ?? (truncate && typeof inner === "string" ? inner : undefined);
    items[i] = cloneElement(
      first,
      { key: first.key ?? "linked", title: keepTitle } as object,
      link(inner),
    );
  }
  return items;
}

export function Td({
  align = "left",
  truncate = false,
  rowHeader = false,
  className,
  children,
  ...props
}: React.ComponentProps<"td"> & {
  align?: Align;
  truncate?: boolean;
  rowHeader?: boolean;
}) {
  const title = truncate && typeof children === "string" ? children : undefined;
  const Cell = rowHeader ? "th" : "td";
  return (
    <Cell
      title={title}
      {...(rowHeader ? { scope: "row" } : {})}
      className={cn(
        "px-3 py-1.5 text-text",
        ALIGN[align],
        truncate && "max-w-0 truncate",
        rowHeader && "font-normal",
        className,
      )}
      {...props}
    >
      {children}
    </Cell>
  );
}
