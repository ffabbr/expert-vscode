import * as vscode from 'vscode';
import { ApiClient } from '../api/client';
import { AuthManager } from '../auth/AuthManager';
import {
  Enrollment, Exercise, Task,
  listEnrollments, listExercisesInCourse, listTasks,
} from '../api/projects';

type Kind = 'signin' | 'semester' | 'course' | 'exercise' | 'task';

interface NodeRefs {
  semester?: string;
  enrollment?: Enrollment;
  exercise?: Exercise;
  task?: Task;
}

export class TaskNode extends vscode.TreeItem {
  constructor(public readonly kind: Kind, label: string, state: vscode.TreeItemCollapsibleState, public readonly refs: NodeRefs = {}) {
    super(label, state);
    if (kind === 'task') {
      this.contextValue = 'codeexpert.task';
      this.command = { command: 'codeexpert.openTask', title: 'Open', arguments: [this] };
      this.iconPath = new vscode.ThemeIcon('file-code');
    } else if (kind === 'semester') {
      this.iconPath = new vscode.ThemeIcon('calendar');
    } else if (kind === 'course') {
      this.iconPath = new vscode.ThemeIcon('book');
    } else if (kind === 'exercise') {
      this.iconPath = new vscode.ThemeIcon('list-tree');
    } else if (kind === 'signin') {
      this.command = { command: 'codeexpert.signIn', title: 'Sign In' };
      this.iconPath = new vscode.ThemeIcon('sign-in');
    }
  }
}

/**
 * Tree: Semester → Course → Exercise (week) → Task.
 *
 * Built from a single `courseSelect.getEnrolledCourses` invoke (returns per-
 * (course, semester) enrollment rows), then per-course exercises and tasks.
 */
export class TaskTreeProvider implements vscode.TreeDataProvider<TaskNode> {
  private readonly _onDidChange = new vscode.EventEmitter<TaskNode | undefined | void>();
  readonly onDidChangeTreeData = this._onDidChange.event;

  private enrollmentsCache?: Enrollment[];
  private exercisesCache = new Map<string, Exercise[]>();   // key=courseId|semester
  private tasksCache     = new Map<string, Task[]>();       // key=courseId|semester

  constructor(private readonly api: ApiClient, private readonly auth: AuthManager) {
    auth.onDidChangeState(() => this.refresh());
  }

  refresh() {
    this.enrollmentsCache = undefined;
    this.exercisesCache.clear();
    this.tasksCache.clear();
    this._onDidChange.fire();
  }

  getTreeItem(n: TaskNode) { return n; }

  async getChildren(node?: TaskNode): Promise<TaskNode[]> {
    const state = await this.auth.getState();
    if (!state.signedIn) {
      return [new TaskNode('signin', 'Sign in to Code Expert…', vscode.TreeItemCollapsibleState.None)];
    }

    try {
      const enrollments = await this.enrollments();

      if (!node) {
        const semesters = [...new Set(enrollments.map((e) => e.semester))].sort(sortSemestersDesc);
        return semesters.map((s) => new TaskNode(
          'semester', formatSemester(s),
          vscode.TreeItemCollapsibleState.Collapsed, { semester: s }));
      }

      if (node.kind === 'semester') {
        const semester = node.refs.semester!;
        const courses = enrollments.filter((e) => e.semester === semester);
        return courses.map((c) => new TaskNode(
          'course', c.name,
          vscode.TreeItemCollapsibleState.Collapsed, { semester, enrollment: c }));
      }

      if (node.kind === 'course') {
        const c = node.refs.enrollment!;
        const exs = await this.exercises(c._id, c.semester);
        return exs.map((e) => new TaskNode(
          'exercise', e.name,
          vscode.TreeItemCollapsibleState.Collapsed,
          { semester: c.semester, enrollment: c, exercise: e }));
      }

      if (node.kind === 'exercise') {
        const c = node.refs.enrollment!;
        const exercise = node.refs.exercise!;
        const tasks = await this.tasksForExercise(c._id, c.semester, exercise.taskIds);
        return tasks.map((t) => new TaskNode(
          'task', t.name, vscode.TreeItemCollapsibleState.None,
          { semester: c.semester, enrollment: c, exercise, task: t }));
      }
    } catch (e) {
      vscode.window.showErrorMessage(`Code Expert: ${(e as Error).message}`);
    }
    return [];
  }

  private async enrollments(): Promise<Enrollment[]> {
    this.enrollmentsCache ??= await listEnrollments(this.api);
    return this.enrollmentsCache;
  }

  private async exercises(courseId: string, semester: string): Promise<Exercise[]> {
    const k = `${courseId}|${semester}`;
    let v = this.exercisesCache.get(k);
    if (!v) { v = await listExercisesInCourse(this.api, courseId, semester); this.exercisesCache.set(k, v); }
    return v;
  }

  private async tasksForExercise(courseId: string, semester: string, taskIds: string[]): Promise<Task[]> {
    const k = `${courseId}|${semester}`;
    let v = this.tasksCache.get(k);
    if (!v) { v = await listTasks(this.api, courseId, semester, taskIds); this.tasksCache.set(k, v); }
    const byId = new Map(v.map((t) => [t._id, t]));
    return taskIds.map((id) => byId.get(id)).filter((t): t is Task => !!t);
  }
}

function formatSemester(key: string): string {
  const m = /^(AS|SS)(\d{2})$/.exec(key);
  if (!m) return key;
  return `${m[1] === 'AS' ? 'Autumn' : 'Spring'} 20${m[2]}`;
}
function sortSemestersDesc(a: string, b: string): number {
  // Year first (desc), then SS before AS within same year (since SS comes after AS chronologically? actually AS is autumn = end-of-year)
  // Order: AS26 > SS26 > AS25 > SS25 ...
  const pa = parse(a), pb = parse(b);
  if (pa.year !== pb.year) return pb.year - pa.year;
  return pb.seasonRank - pa.seasonRank;
  function parse(k: string) {
    const m = /^(AS|SS)(\d{2})$/.exec(k);
    return m ? { year: 2000 + Number(m[2]), seasonRank: m[1] === 'AS' ? 2 : 1 } : { year: 0, seasonRank: 0 };
  }
}
