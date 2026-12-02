import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SampleBanner } from "./sample-banner";

describe("SampleBanner", () => {
  it("links to /projects when signed in", () => {
    expect(renderToStaticMarkup(<SampleBanner signedIn />)).toContain('href="/projects"');
  });
  it("has no links signed out", () => {
    const html = renderToStaticMarkup(<SampleBanner signedIn={false} />);
    expect(html).not.toContain("href=");
    expect(html).not.toMatch(/sign[- ]?(in|up)/i);
  });
});
