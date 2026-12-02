import Link from "next/link";
import type { BriefingPayload } from "../../../../server/insights/write";
import { cardHeading, cardLinkText, type CardTone } from "./view-model";

const TONE: Record<CardTone, { text: string; mark: string }> = {
  good: { text: "text-good", mark: "▲" },
  bad: { text: "text-bad", mark: "▼" },
  neutral: { text: "text-text-muted", mark: "●" },
};

/** The Briefing's insight rows: tone label, title and one-line body; each whole row links to its page. */
export function BriefingCards({ projectId, cards }: { projectId: string; cards: BriefingPayload["cards"] }) {
  if (cards.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-col">
      {cards.map((c, i) => {
        const heading = cardHeading(c);
        const tone = TONE[heading.tone];
        const linkText = cardLinkText(c.href);
        const bodyId = `briefing-card-${i}`;
        return (
          <li key={`${c.kind}:${c.href}:${c.title}`} className="border-t border-border">
            <Link
              href={`/p/${encodeURIComponent(projectId)}${c.href}`}
              aria-label={`${heading.label}: ${c.title}. ${linkText}`}
              aria-describedby={bodyId}
              className="group my-px flex gap-3 rounded-md px-2 py-3 outline-none transition-colors hover:bg-panel-hover focus-visible:bg-panel-hover focus-visible:ring-2 focus-visible:ring-accent"
            >
              <span className="flex w-[156px] shrink-0 flex-col gap-0.5">
                <span className={`flex gap-1.5 text-[11px] font-medium leading-5 ${tone.text}`}>
                  <span aria-hidden className="text-[9px] leading-5">
                    {tone.mark}
                  </span>
                  {heading.label}
                </span>
                <span
                  aria-hidden
                  className="pl-[15px] text-[11px] leading-4 text-text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                >
                  {linkText}
                </span>
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium leading-5 text-text">{c.title}</span>
                <span id={bodyId} className="mt-0.5 block text-xs leading-[18px] text-text-muted">
                  {c.body}
                </span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
