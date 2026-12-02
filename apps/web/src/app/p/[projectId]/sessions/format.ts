const fmt = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
const fmtTime = new Intl.DateTimeFormat("en-US", { timeStyle: "medium", timeZone: "UTC" });

export const formatDateTimeUtc = (iso: string) => `${fmt.format(new Date(iso))} UTC`;
export const formatTimeUtc = (iso: string) => fmtTime.format(new Date(iso));
