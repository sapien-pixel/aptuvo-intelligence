import { describe, expect, it, vi } from "vitest";
import { getLandingData, LANDING_SNAPSHOT } from "./data";

const getDb = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error("postgres down");
  }),
);
const cacheLife = vi.hoisted(() => vi.fn());
vi.mock("../db/client", () => ({ getDb }));
// Outside Next there is no cache scope to set a lifetime on.
vi.mock("next/cache", () => ({ cacheLife }));

describe("getLandingData", () => {
  it("returns the snapshot, logged, when the load throws, and keeps it only briefly", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await getLandingData()).toBe(LANDING_SNAPSHOT);
    expect(getDb).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith("landing data failed", expect.objectContaining({ message: "postgres down" }));
    error.mockRestore();
    // A throw inside 'use cache' would fail the build; an "hours" lifetime would freeze the snapshot.
    expect(cacheLife).toHaveBeenCalledExactlyOnceWith({ stale: 60, revalidate: 60, expire: 3600 });
  });
});
