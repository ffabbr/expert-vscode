import { ApiClient } from './client';
import { CURRENT_SNAPSHOT } from './projects';

export interface JobState {
  created?: unknown;
  fetched?: unknown;
  started?: unknown;
  startedCount?: number;
  done?: unknown;
  terminated?: unknown;
}

export interface JobUpdate {
  _id: string;
  projectId: string;
  state: JobState;
  action: 'test' | 'run' | 'compile' | 'submit' | string;
  dockerImageRepoDigest?: string;
}

const STREAM_END = '<cx:end/>';

/** Start a public-test job. Returns the jobId. */
export async function startTestJob(api: ApiClient, projectId: string): Promise<string> {
  return api.invoke<string>('jobs_test', { projectId, snapshotId: CURRENT_SNAPSHOT });
}

/**
 * Drive a job to completion:
 *   1. subscribe to `jobs.status`,
 *   2. wait for state.started (otherwise `stream_read` returns `<cx:end/>` immediately),
 *   3. sequentially `invoke stream_read` until `<cx:end/>`,
 *   4. resolve once both the stream has ended AND status reaches done/terminated.
 */
export async function streamJob(
  api: ApiClient,
  jobId: string,
  onText: (chunk: string) => void,
  onState?: (s: JobUpdate) => void,
): Promise<void> {
  let started = false;
  let stateDone = false;
  let aborted = false;
  let resolveStarted!: () => void;
  const startedPromise = new Promise<void>((r) => { resolveStarted = r; });

  // Subscribe first so we don't miss the `started` transition.
  const subHandle = await api.subscribe<JobUpdate>('jobs.status', { jobId }, (j, tag) => {
    if (tag === 'complete' || !j) return;
    onState?.(j);
    if (j.state?.started && !started) { started = true; resolveStarted(); }
    if (j.state?.done || j.state?.terminated) {
      stateDone = true;
      // If we never saw a `started` (job failed before starting), unblock the stream poller.
      if (!started) { started = true; resolveStarted(); }
    }
  });

  try {
    // Bail out if the job never starts within 30s.
    await Promise.race([
      startedPromise,
      new Promise<void>((_, rej) => setTimeout(() => rej(new Error('job did not start within 30s')), 30_000)),
    ]);

    while (!aborted) {
      let chunk: string;
      try {
        chunk = await api.invoke<string>('stream_read', jobId);
      } catch (e) {
        onText(`\n[stream_read error: ${(e as Error).message}]\n`);
        break;
      }
      if (chunk === STREAM_END) break;
      if (chunk) onText(chunk);
      // If server returned empty AND the job has already finished, stop.
      else if (stateDone) break;
    }
  } finally {
    aborted = true;
    subHandle.unsubscribe();
  }
}
