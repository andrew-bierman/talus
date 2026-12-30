import { describe, expect, it } from "bun:test";
import type { OperatorJob } from "@/lib/api";
import { resolveActiveCustomJob } from "@/features/library/LibraryCatalogSections";
import { slugifyTrackFilename } from "./TripsPanel";

function makeJob(overrides: Partial<OperatorJob> & { id: string }): OperatorJob {
  return {
    kind: "acquire",
    action: "acquire",
    status: "running",
    stage: "download",
    progress: 10,
    startedAt: "2026-12-30T10:00:00Z",
    ...overrides,
  } as OperatorJob;
}

describe("slugifyTrackFilename", () => {
  it("normalizes mixed punctuation, spaces, and empty names", () => {
    expect(slugifyTrackFilename("Mosquito Pass — Day 1!")).toBe("mosquito-pass-day-1.gpx");
    expect(slugifyTrackFilename("   ---   ")).toBe("talus-track.gpx");
    expect(slugifyTrackFilename("Leadville_Loop")).toBe("leadville-loop.gpx");
  });
});

describe("resolveActiveCustomJob", () => {
  it("prefers lastCustomJobID and otherwise selects the latest non-catalog acquire job in one pass", () => {
    const catalogIDs = new Set(["colorado-central"]);
    const jobs: Record<string, OperatorJob> = {
      j1: makeJob({ id: "j1", regionId: "colorado-central", startedAt: "2026-12-30T12:00:00Z" }),
      j2: makeJob({ id: "j2", regionId: "custom-a", startedAt: "2026-12-30T09:00:00Z" }),
      j3: makeJob({ id: "j3", kind: "backup", regionId: "custom-z", startedAt: "2026-12-30T13:00:00Z" }),
      j4: makeJob({ id: "j4", regionId: "custom-b", startedAt: "2026-12-30T11:00:00Z" }),
    };

    expect(resolveActiveCustomJob(jobs, "j2", catalogIDs)?.id).toBe("j2");
    expect(resolveActiveCustomJob(jobs, null, catalogIDs)?.id).toBe("j4");
    expect(resolveActiveCustomJob(jobs, "missing", catalogIDs)?.id).toBe("j4");
    expect(resolveActiveCustomJob({ j1: jobs.j1!, j3: jobs.j3! }, null, catalogIDs)).toBeNull();
  });
});
