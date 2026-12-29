import { isJobActive, type JobLogs, type OperatorJob } from "@/lib/api";

export function sameJobLogs(current: JobLogs | undefined, next: JobLogs): boolean {
  if (!current) return false;
  return (
    current.id === next.id &&
    current.truncated === next.truncated &&
    current.lines.length === next.lines.length &&
    current.lines.every((line, index) => line === next.lines[index])
  );
}

// An open logs panel polls only while its job is active, or until the job
// list catches up with a newly started job. Completed logs are fetched once.
export function shouldPollJobLogs(job: OperatorJob | undefined): boolean {
  return !job || isJobActive(job.status);
}
