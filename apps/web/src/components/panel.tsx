import { cn } from "@/lib/utils";

/** A bordered surface with an optional title row (title left, action right). */
export function Panel({
  className,
  title,
  action,
  children,
}: {
  className?: string;
  title?: React.ReactNode;
  action?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <section className={cn("rounded-lg border border-border bg-panel", className)}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
          {title && <h2 className="text-[13px] font-medium text-text">{title}</h2>}
          {action && <div className="text-xs text-text-muted">{action}</div>}
        </header>
      )}
      {children}
    </section>
  );
}
