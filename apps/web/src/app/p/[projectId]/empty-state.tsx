import { Panel } from "@/components/panel";

export function EmptyState({ title, body, action }: { title: string; body: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Panel className="px-4 py-10 text-center">
      <p className="text-[15px] font-medium text-text">{title}</p>
      <p className="mx-auto mt-1 max-w-prose text-[13px] text-text-muted">{body}</p>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </Panel>
  );
}
