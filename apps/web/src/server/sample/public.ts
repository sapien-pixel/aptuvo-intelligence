/**
 * The one project signed-out visitors may read, and only while its row has `is_sample = true`.
 * Other `is_sample` rows (leftovers from tests or old seeds) stay private.
 */
export const SAMPLE_PROJECT_ID = "prj_sample";

const DEMO_PATH = new RegExp(`^/p/${SAMPLE_PROJECT_ID}(?:/|$)`);

/**
 * True for `/p/prj_sample` and anything under it. Dot segments are resolved first (the URL
 * parser also treats `%2e%2e` as `..`), so `/p/prj_sample/../prj_other` is not a demo path.
 */
export function isPublicDemoPath(pathname: string): boolean {
  // Exactly one leading slash: `//x/...` and `\\x/...` would parse as a host, not a path.
  if (!/^\/(?![/\\])/.test(pathname)) return false;
  let normalised: string;
  try {
    normalised = new URL(pathname, "http://localhost").pathname;
  } catch {
    return false;
  }
  return DEMO_PATH.test(normalised);
}

/**
 * True when the id in `/p/<id>` is percent-encoded. Next decodes it, so `/p/%70rj_sample` opens the
 * sample though `isPublicDemoPath` is false. Generated ids (`prj_` + nanoid: A-Z a-z 0-9 _ -) never
 * need encoding.
 */
export function hasEncodedProjectId(pathname: string): boolean {
  return /^\/p\/+[^/]*%/.test(pathname);
}
