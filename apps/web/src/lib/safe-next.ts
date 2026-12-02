export const DEFAULT_NEXT = "/projects";

/** True for same-origin relative paths ("/x"), false for anything that could leave the site. */
export function isSafeRelativePath(value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  // Browsers treat "\" like "/" ("/\evil.com" is protocol-relative); control chars enable header tricks.
  return !/[\\\u0000-\u001f\u007f]/.test(value);
}

/** Where to go after sign-in: the `next` search param if it is a safe relative path, else /projects. */
export function safeNext(next: string | string[] | null | undefined): string {
  const value = Array.isArray(next) ? next[0] : next;
  return value && isSafeRelativePath(value) ? value : DEFAULT_NEXT;
}
