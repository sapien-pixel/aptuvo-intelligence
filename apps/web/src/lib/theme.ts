export type Theme = "dark" | "light";

export const THEME_COOKIE = "theme";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

/** Anything but an explicit "light" is dark (dark is the default). */
export function themeFromCookie(value: string | undefined): Theme {
  return value === "light" ? "light" : "dark";
}

/**
 * Runs inline in <head> before first paint. The root layout cannot read cookies()
 * (cacheComponents would make every page dynamic), so this script is the source of truth.
 */
export const THEME_INIT_SCRIPT = `(function(){var m=document.cookie.match(/(?:^|;\\s*)${THEME_COOKIE}=([^;]*)/);var l=m&&m[1]==="light";if(l){document.documentElement.classList.remove("dark")}else{document.documentElement.classList.add("dark")}})();`;

/** Client only: persists the choice for a year and applies it immediately. */
export function setThemeCookie(t: Theme): void {
  document.cookie = `${THEME_COOKIE}=${t}; max-age=${ONE_YEAR_SECONDS}; path=/; samesite=lax`;
  document.documentElement.classList.toggle("dark", t === "dark");
}
