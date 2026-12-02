/** Labelling calls Claude, so a page view starts it only for someone who can write the project. */
export function shouldLabelOnView({ canWrite, pending }: { canWrite: boolean; pending: number }): boolean {
  return canWrite && pending > 0;
}
