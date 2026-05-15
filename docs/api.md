# Code Expert protocol — recon notes

## Transport

- **Endpoint:** `wss://expert.ethz.ch/socket.io/?connectionId=<rand>&EIO=4&transport=websocket`
- **Framing:** Socket.IO v4 with msgpack parser (`socket.io-msgpack-parser`)
- **Namespace:** `/cx`
- **Frame shape:** `{ type, data, nsp, id?, options? }` (msgpack)
  - `type`: 0=CONNECT, 2=EVENT, 3=ACK
  - `data`: `[eventName, …args]`
  - `id`: ack correlation id

## Auth

- httpOnly signed cookie **`id`** on `expert.ethz.ch` (Express `cookie-parser` `s:<value>.<sig>`).
- Set during SWITCH edu-ID OAuth callback.
- Attached to WS handshake via the `Cookie` header.

## App-level handshake

```
client → emit("initSocket",     { version: "13.11.6" })
client → emit("initConnection", { connectionId, loggedIn: true })
```

## RPC patterns

### One-shot invoke (with ack)
```
client → emit("invoke", "<method>", ...args)
server → ACK with Either<E, R>   (often nested Right<Right<R>>)
```

### Reactive subscribe
```
client → emit("subscribe", "<method>", args, subId, { options: { compress: true } })
server → push [subId, { _tag: "ready"   }]
server → push [subId, { _tag: "initial", value: R }]
server → push [subId, { _tag: "update",  value: R }]
server → push [subId, { _tag: "count",   value: N }]    // for unread counters
server → push [subId, { _tag: "trigger" }]              // notification trigger
server → push [subId, { _tag: "complete"}]
```

### Heartbeat
```
client → invoke("users.connections.ping", { location, status })
```

## Methods — startup / shared

| Method | Kind | Args | Returns |
|---|---|---|---|
| `users.profile` | subscribe | `undefined` | `[{_id, email, firstname, lastname, gender, language, legi, username}]` |
| `user.capabilities` | subscribe | `undefined` | `[{_id, roles: ["enrolled","login"]}]` |
| `config.config` | invoke | — | `{ltiUrl, rootUrl, webAuthnEnabled}` |
| `settings.getPublicSettings` | subscribe | `{key}` | one of: `Semesters`, `PageTitle`, `HeaderColor`, `ExamMode`, `TigerPython`, `SuspensionPeriods`, … |
| `notifications.global` | subscribe | `undefined` | global notifications |

## Methods — dashboard (course/exercise listing)

| Method | Kind | Args | Returns |
|---|---|---|---|
| `courseSelect.getEnrolledCourses` | subscribe | `undefined` | enrolled courses |
| `courses.getSemesterAndFeature` | subscribe | `undefined` | semester + feature flags |
| `enrolledExercises_exercisesInCourse` | subscribe | course-bound | `[{_id, name, dueDate, courseId, semester, type, public, taskIds, …}]` — "weeks" |
| `enrolledExercises_tasksInCourse` | subscribe | course-bound | `[{_id, courseId, grading, kind:"code", masterSolutionId, name, semester, studentTemplateId}]` |
| `enrolledExercises_templateProjectsInCourse` | subscribe | course-bound | `[{_id, useCase:"studentTemplate", taskId, courseId, publishedSnapshotId, …}]` |
| `enrolledExercises_submissionsInCourse` | subscribe | course-bound | submission history with `additionalResults:{T1:"OK",T2:"WA"}`, `autograderResult`, `result`, `cherryPicked`, `projectId`, `taskId`, … |
| `enrolledExercises_isCourseStaff` | subscribe | — | staff flag |
| `groups.getUpdates` | subscribe | — | groups |
| `messages.getLastForUser` | subscribe | — | last message |
| `messages.countUnreadUserMessages` | subscribe | — | `{count}` |
| `notifications.getForUser` | subscribe | — | user notifs |
| `notifications.countUnreadUserNotifications` | subscribe | — | `{count}` |
| `submissions.forStudentAppointment` | subscribe | — | per-appointment subs |
| `quizzes.publishSnapshots` | subscribe | — | quizzes |

## Methods — open a task

URL pattern: `/solve/<taskId>` redirects to `/ide2/<projectId>`.

```
invoke("ide_getOrCreateStudentAttempt", taskId)
  → { _tag:"Right", right: { projectId, type:"projectId" } }
```

Then in parallel:

| Method | Kind | Args | Returns |
|---|---|---|---|
| `ide_getProjectSelection` | invoke | `{projectId, showSolution}` | `Right<{_tag:"studentAttempt", value:{_tag:"studentProject", value:{solutionId}}}>` |
| `project.byId` | subscribe | `{projectId}` | `[{_id, useCase:"studentAttempt", name, courseId, semester, taskId, lastUpdate}]` |
| `project_getInfoActionsAndLimits` | invoke | `{projectId}` | `{accessLevel:"rw", role:"student", actions:["compile","run","submit","test"], limits:{compile,submit,test,run,repl,browser}, headerColor, regradeInfo}` |
| `courses_getCourseSettings` | invoke | `{courseId}` | `{_id, url, cherryPickMechanism, codeExamples, messages, lti, acceptedAffiliations, codeExpertSync}` |
| `project_getProjectTree` | invoke | `{projectId, diffTree, role, snapshotId}` | `{tree:[…], lastChange}` (see below) |
| `project_getOriginUseCase` | invoke | `{projectId}` | `Right<Some<"studentTemplate">>` |
| `ide_getNeighbouringCodeTasks` | invoke | `taskId` | `[prev, next]` (Option) |
| `ide_getDescription` | invoke | `{projectId, snapshotId}` | `{_tag:"complex", value:{en:{key, content:<markdown>, name, default, order}}}` |
| `ide_getSyncStates` | invoke | `{projectId, snapshotId, role, keys:[…]}` | per-file sync state |
| `project_getCherryPickMechanism` | invoke | `projectId` | `{cherryPickMechanism, locked, type, courseId}` |
| `print_getUrlForProject` | invoke | `{projectId}` | print URL |
| `project.lastUpdate` | subscribe | `{projectId}` | reactive lastUpdate |
| `submissions.getProjectSubmissions` | subscribe | `projectId` | submissions stream |
| `environments_forProject` | invoke | `{projectId}` | `{project, environment:{slug:"java-17", name:"Java 17 (Open JDK 17.0.9)", successor}}` |
| `snapshots_getReviewId` | invoke | `projectId` | review id |

### Project tree node shape

```ts
type TreeNode = {
  title: string;          // file or directory name
  key:   string;          // stable id (used as fileKey)
  path:  string;          // absolute project-local path (e.g. "/algorithms/Graph.java")
  type:  string;          // mime ("inode/directory", "text/x-java-source", "text/plain", …)
  permissions: { phase: string[], read: string[], write: string[] };
  originKey: string;
  readOnly: boolean;
  isLeaf: boolean;
  fileId?: string;        // only for files (not directories)
  siblingNames?: string[];
  children?: TreeNode[];
  root?: true;
}
```

`readOnly:true` files (e.g. `In.java`, `Graph.java`, all `public/*.in/out`) should not be pushed back.

## Methods — open a file

Clicking a file fires:

| Method | Kind | Args | Returns |
|---|---|---|---|
| `project.projectFile` | subscribe | `{key:<fileKey>, projectId, snapshotId}` | reactive file metadata |
| `ide_getSyncState`    | invoke | `{projectId, snapshotId, role, key}` | `"identical" \| …` |
| `editor_getEditorMetadata` | invoke | `{projectId, fileKey}` | `Some<{_id, type, permissions, size, fileId, version, name, originKey, …}>` |
| `ide_isDescriptionFile` | invoke | `{projectId, snapshotId, key}` | `boolean` |
| `editor_getFileContent` | invoke | `{projectId, fileKey, snapshotId, end:131072}` | **`{content:string, truncated:boolean}`** |

131072 = 128KB chunk size — files larger than that have `truncated:true` and need to be paged (presumably with a `start` field, TBD).

## Methods — run public tests

```
invoke("jobs_test", { projectId, snapshotId })
  → { _tag:"Right", right: { _tag:"Right", right: <jobId:string> } }

subscribe("jobs.status", { jobId })
  → initial { _id, projectId, state:{ created }, action:"test" }
  → update  { state:{ created, fetched, started, startedCount } }
  → update  { state:{ ..., done, terminated } }      // job finished
```

Concurrently, **poll output** with `invoke("stream_read", jobId)` repeatedly:

```
→ "Compilation successful\r\n"
→ "\r\nThe time limit for this exercise is 1 seconds.\r\n\r\n[33mTesting solution"
→ ".\r\n"
→ "[33m  Test set 1: [31mWrong answer[0m (0.001)\r\n[33m\r\nTotal score: [0m0 / 100 [[32m[0m                    ]\r\n"
→ "<cx:end/>"        // terminator
```

The grader output is **unstructured terminal text with ANSI escape codes** — no per-test JSON. Render as-is in an Output channel.

Buttons in IDE → action mapping: **Test** = `jobs_test`, **Run** = likely `jobs_run`, **Compile** = likely `jobs_compile`, **Submit** = `submissions_create` (then probably `jobs.status` with `action:"submit"`).

## Methods — submit

```
invoke("submissions_create", projectId)
  → { _tag:"Right", right: { _id, late? } }
```

Submission result delivery: arrives via the `submissions.getProjectSubmissions` subscription (already open during IDE session). Each submission shows up with `result`, `autograderResult` (0–1), and `additionalResults:{T1:"OK",T2:"WA"}`.

## Methods — save file (TBD)

Not yet captured. Likely `editor_setFileContent` or `files_save`. Capture by typing in the web editor and saving.

## Useful identifiers seen

- `taskId` — stable per-task across users (e.g. `JvTkYyKh5J66ivzvx` = "Santa Claus")
- `projectId` — per-student attempt (e.g. `fqJ6duuxKZEYtCWpp`)
- `studentTemplateId` — the template project to clone
- `snapshotId` — versioned snapshot; `{_ext:0,_v:0}` means "current" (msgpack ext type 0)
- `fileKey` — stable file id within a project
- `fileId` — content-addressed file id (deduped on server)
