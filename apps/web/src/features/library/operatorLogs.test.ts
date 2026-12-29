import { describe, expect, test } from "bun:test";
import type { JobLogs, OperatorJob } from "@/lib/api";
import { sameJobLogs, shouldPollJobLogs } from "./operatorLogs";

const logs = (overrides: Partial<JobLogs> = {}): JobLogs => ({
  id: "job-1",
  status: "running",
  lines: ["Fetching tiles", "Writing archive"],
  truncated: false,
  ...overrides,
});

const job = (status: string): OperatorJob => ({
  id: "job-1",
  kind: "acquire",
  regionId: "moab-se-utah",
  status,
  stage: status,
  progress: 0,
  cancelable: true,
  startedAt: "2026-12-29T00:00:00Z",
});

describe("operator log polling", () => {
  test("treats identical log tails as unchanged", () => {
    expect(sameJobLogs(undefined, logs())).toBe(false);
    expect(sameJobLogs(logs(), logs())).toBe(true);
    expect(sameJobLogs(logs(), logs({ lines: ["Fetching tiles", "Writing archive", "Done"] }))).toBe(false);
    expect(sameJobLogs(logs(), logs({ truncated: true }))).toBe(false);
  });

  test("polls active or not-yet-listed jobs, not finished ones", () => {
    expect(shouldPollJobLogs(undefined)).toBe(true);
    expect(shouldPollJobLogs(job("queued"))).toBe(true);
    expect(shouldPollJobLogs(job("running"))).toBe(true);
    expect(shouldPollJobLogs(job("completed"))).toBe(false);
    expect(shouldPollJobLogs(job("canceled"))).toBe(false);
    expect(shouldPollJobLogs(job("failed"))).toBe(false);
  });
});
