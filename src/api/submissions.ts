import { ApiClient } from './client';

export interface SubmissionRow {
  _id: string;
  projectId: string;
  feedbackProjectId?: string;
  submissionJobId?: string;
  taskId?: string;
  result?: number | null;
  autograderResult?: number | null;
  additionalResults?: Record<string, string>;
  cherryPicked?: boolean;
}

/**
 * Trigger a submission. The ack carries only `{late: boolean}`; the new
 * submission row (with `feedbackProjectId` for the "open in browser" link) is
 * pushed through the `submissions.getProjectSubmissions` subscription.
 */
export async function createSubmission(
  api: ApiClient,
  projectId: string,
): Promise<{ late: boolean }> {
  return api.invoke<{ late: boolean }>('submissions_create', projectId);
}

/**
 * Subscribe to a project's submissions stream and return a handle that lets
 * the caller (a) note the existing submission ids on the `initial` frame and
 * (b) await the next unseen row.
 *
 * Subscribe BEFORE calling `createSubmission` so the new row's arrival isn't missed.
 */
export async function watchForNextSubmission(
  api: ApiClient,
  projectId: string,
): Promise<{
  next: (timeoutMs: number) => Promise<SubmissionRow>;
  close: () => void;
}> {
  const seen = new Set<string>();
  let resolveNext: ((r: SubmissionRow) => void) | undefined;
  let rejectNext: ((e: Error) => void) | undefined;

  const handle = await api.subscribe<unknown>(
    'submissions.getProjectSubmissions',
    projectId,
    (raw, tag) => {
      const rows = normalizeRows(raw);
      if (rows.length === 0) return; // ignore ready/count/trigger frames
      if (tag === 'initial') {
        for (const r of rows) seen.add(r._id);
        return;
      }
      for (const r of rows) {
        if (!seen.has(r._id)) {
          seen.add(r._id);
          resolveNext?.(r);
          resolveNext = undefined;
          return;
        }
      }
    },
  );

  return {
    next: (timeoutMs: number) => new Promise<SubmissionRow>((res, rej) => {
      resolveNext = res;
      rejectNext = rej;
      setTimeout(() => {
        if (resolveNext) {
          resolveNext = undefined;
          rejectNext = undefined;
          rej(new Error('Timed out waiting for submission row'));
        }
      }, timeoutMs);
    }),
    close: () => handle.unsubscribe(),
  };
}

function normalizeRows(raw: unknown): SubmissionRow[] {
  if (Array.isArray(raw)) return raw.filter((r): r is SubmissionRow => !!r && typeof r === 'object' && '_id' in r);
  if (raw && typeof raw === 'object' && '_id' in raw) return [raw as SubmissionRow];
  return [];
}
