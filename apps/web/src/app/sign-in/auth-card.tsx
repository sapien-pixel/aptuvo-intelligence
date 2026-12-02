import { BRAND } from "@tributary/schema";

export function AuthCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <main className="flex flex-1 items-center justify-center bg-bg px-4 py-16 text-text">
      <div className="w-full max-w-sm">
        <p className="mb-6 text-center text-[15px] font-semibold">{BRAND.name}</p>
        <section className="rounded-lg border border-border bg-panel p-6">
          <h1 className="mb-4 text-[19px] font-semibold">{title}</h1>
          {children}
        </section>
      </div>
    </main>
  );
}
