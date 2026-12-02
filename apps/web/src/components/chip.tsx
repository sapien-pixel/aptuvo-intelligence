import { cn } from "@/lib/utils";

const TONES = {
  neutral: "border-border text-text-muted",
  accent: "border-accent/40 text-accent",
  good: "border-good/40 text-good",
  warn: "border-warn/40 text-warn",
} as const;

export function Chip({
  tone = "neutral",
  className,
  ...props
}: React.ComponentProps<"span"> & { tone?: keyof typeof TONES }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium leading-4",
        TONES[tone],
        className,
      )}
      {...props}
    />
  );
}
