import type { ClientKind } from "@tributary/schema";

export function toClientKind(name: string | undefined): ClientKind {
  if (!name) return "other";
  if (/chatgpt|openai/i.test(name)) return "chatgpt";
  if (/claude|anthropic/i.test(name)) return "claude";
  return "other";
}
