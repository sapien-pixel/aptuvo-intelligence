/** ChatGPT: attach from `window.openai.toolResponseMetadata` now and whenever globals change. */
let listening = false;

export function resetHosts(): void {
  listening = false;
}

export function watchChatGPT(attach: (meta: unknown) => void): void {
  const w = window as unknown as { openai?: { toolResponseMetadata?: unknown } };
  if (!w.openai) return;
  attach(w.openai.toolResponseMetadata);
  if (listening) return;
  listening = true;
  window.addEventListener("openai:set_globals", (e) => {
    try {
      const g = (e as CustomEvent).detail?.globals;
      attach(g?.toolResponseMetadata ?? w.openai?.toolResponseMetadata);
    } catch {
      /* swallow */
    }
  });
}
