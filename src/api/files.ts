import { ApiClient } from './client';
import { CURRENT_SNAPSHOT } from './projects';

export interface TreeNode {
  title: string;
  key: string;
  path: string;
  type: string;
  permissions: { phase: string[]; read: string[]; write: string[] };
  originKey: string;
  readOnly: boolean;
  isLeaf: boolean;
  fileId?: string;
  children?: TreeNode[];
  root?: boolean;
}

export interface ProjectTree {
  tree: TreeNode[];
  lastChange: number;
}

export async function getProjectTree(api: ApiClient, projectId: string): Promise<ProjectTree> {
  return api.invoke<ProjectTree>('project_getProjectTree', {
    projectId, diffTree: false, role: 'student', snapshotId: CURRENT_SNAPSHOT,
  });
}

export async function getFileContent(
  api: ApiClient,
  projectId: string,
  fileKey: string,
): Promise<{ content: string; truncated: boolean }> {
  return api.invoke('editor_getFileContent', {
    projectId, fileKey, snapshotId: CURRENT_SNAPSHOT, end: 131072,
  });
}

/**
 * Push the full content of a file to Code Expert. Mirrors the web IDE's
 * autosave call — replaces the file (no diff). Returns the autosave id.
 */
export async function pushFileContent(
  api: ApiClient,
  projectId: string,
  fileKey: string,
  fileContent: string,
): Promise<string> {
  const r = await api.invoke<{ _tag: 'insert' | 'update'; value: string }>(
    'autosaves_set',
    { projectId, fileKey, fileContent },
  );
  return r.value;
}

/**
 * Recursively walk a tree, yielding every file leaf with its absolute path.
 */
export function* walkFiles(node: TreeNode | TreeNode[]): Generator<TreeNode> {
  const nodes = Array.isArray(node) ? node : [node];
  for (const n of nodes) {
    if (n.isLeaf) yield n;
    else if (n.children) yield* walkFiles(n.children);
  }
}
