import { ApiClient } from './client';

export interface Semester { key: string; current: boolean; visible: boolean }

/** One row per (course, semester) the user is enrolled in. */
export interface Enrollment {
  _id: string;            // courseId
  name: string;
  url: string;            // slug like "ALGOWAHR"
  semester: string;       // "SS26"
  analytics?: { active: boolean; displayedData?: string[] };
  messages?: { active: boolean };
  lti?: { active: boolean };
  codeExamples?: boolean;
  appointments?: { active: boolean };
}

export interface Exercise {
  _id: string; name: string; courseId: string; semester: string;
  type: string; public: string; solutionPublic?: string;
  taskIds: string[]; conditional: boolean; requiredXP: number;
}
export interface Task {
  _id: string; name: string; courseId: string; semester: string;
  kind: string; masterSolutionId?: string; studentTemplateId?: string;
  grading?: { minimumPoints: number; maximumPoints: number; xp: number; xpMode: string };
}

/** All enrollments. One row per (course, semester). */
export async function listEnrollments(api: ApiClient): Promise<Enrollment[]> {
  return api.invoke<Enrollment[]>('courseSelect.getEnrolledCourses');
}

/** Exercises (a.k.a. "weeks") for a course in a given semester. */
export async function listExercisesInCourse(
  api: ApiClient, courseId: string, semester: string,
): Promise<Exercise[]> {
  return firstInitial<Exercise[]>(api, 'enrolledExercises_exercisesInCourse',
    { courseId, semester, type: 'exercise' },
    (rows: any[]) => rows ?? []);
}

/** Task details (name, grading, templates) for a set of taskIds in a course+semester. */
export async function listTasks(
  api: ApiClient, courseId: string, semester: string, taskIds: string[],
): Promise<Task[]> {
  if (taskIds.length === 0) return [];
  return firstInitial<Task[]>(api, 'enrolledExercises_tasksInCourse',
    { courseId, semester, taskIds },
    (rows: any[]) => rows ?? []);
}

/** Turn a taskId into a projectId, creating a student attempt if needed. */
export async function getOrCreateStudentAttempt(api: ApiClient, taskId: string): Promise<string> {
  const r = await api.invoke<{ projectId: string; type: string }>('ide_getOrCreateStudentAttempt', taskId);
  return r.projectId;
}

export interface DescriptionPayload {
  _tag: 'complex' | 'simple';
  value: Record<string, { key: string; content: string; name: string; default: boolean; order: number }>;
}
export async function getDescription(api: ApiClient, projectId: string): Promise<string> {
  const d = await api.invoke<DescriptionPayload>('ide_getDescription', { projectId, snapshotId: CURRENT_SNAPSHOT });
  const langs = Object.values(d.value);
  const def = langs.find((l) => l.default) ?? langs[0];
  return def?.content ?? '';
}

/**
 * Sentinel for "current snapshot" — the server expects this field to be the
 * msgpack `undefined` ext marker (`d4 00 00`). socket.io-msgpack-parser encodes
 * the JS value `undefined` as that exact byte sequence; encoding a plain object
 * like `{_ext:0,_v:0}` produces a 4-byte map instead, which the server rejects
 * with `Received invalid arguments`.
 */
export const CURRENT_SNAPSHOT: undefined = undefined;

/** Wait for the first `initial` frame from a subscription, then unsubscribe. */
async function firstInitial<T>(
  api: ApiClient, method: string, args: unknown, pick: (value: any) => T,
): Promise<T> {
  return new Promise<T>(async (resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method}: timeout`)), 15_000);
    let handle: { unsubscribe(): void } | undefined;
    try {
      handle = await api.subscribe<any>(method, args, (value, tag) => {
        if (tag === 'initial') {
          clearTimeout(timer);
          try { resolve(pick(value)); }
          catch (e) { reject(e as Error); }
          finally { handle?.unsubscribe(); }
        }
      });
    } catch (e) { clearTimeout(timer); reject(e as Error); }
  });
}
