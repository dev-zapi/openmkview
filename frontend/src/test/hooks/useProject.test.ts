import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { useProject } from '../../hooks/useProject';
import { projectStore } from '../../stores/projectStore';
import { appStore } from '../../stores/appStore';
import { openProjectStore } from '../../stores/openProjectStore';
import { editorStore } from '../../stores/editorStore';
import { fileStore } from '../../stores/fileStore';
import { api } from '../../services/api';
import type { FileNode, Project } from '../../types';

vi.mock('../../services/api', () => ({
  api: {
    getFileTree: vi.fn().mockResolvedValue([]),
    getFileContent: vi.fn(),
    closeProject: vi.fn().mockResolvedValue(undefined),
    updateProjectColor: vi.fn().mockResolvedValue(undefined),
    updateProject: vi.fn(),
    searchFavicons: vi.fn(),
    getFileRawUrl: vi.fn((relativePath: string, projectId: number) =>
      `/api/files/raw?relativePath=${encodeURIComponent(relativePath)}&project_id=${projectId}`
    ),
  },
}));

describe('useProject', () => {
  const project: Project = {
    id: 1,
    name: 'alpha',
    path: '/workspace/alpha',
    color: '#123456',
  };

  beforeEach(() => {
    projectStore.setProjects([]);
    projectStore.setActiveProject(null);
    editorStore.reset();
    fileStore.reset();
    vi.clearAllMocks();
    appStore.setActiveTab('preview');
    appStore.closeColorPicker();
    appStore.closeOpenProjectDialog();
    openProjectStore.resetAll();
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 1200,
    });
    Object.defineProperty(window, 'innerHeight', {
      writable: true,
      configurable: true,
      value: 900,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens the open-project dialog', () => {
    const { openProject } = useProject();

    openProject();

    expect(appStore.openProjectDialogOpen()).toBe(true);
  });

  it('closes the open-project dialog', () => {
    const { closeOpenProjectDialog } = useProject();
    appStore.openOpenProjectDialog();

    closeOpenProjectDialog();

    expect(appStore.openProjectDialogOpen()).toBe(false);
  });

  it('returns project color style when color exists', () => {
    const { getColorStyle } = useProject();

    expect(getColorStyle(project)).toEqual({ background: '#123456' });
  });

  it('returns empty color style when color is missing', () => {
    const { getColorStyle } = useProject();

    expect(getColorStyle({ ...project, color: undefined })).toEqual({});
  });

  it('uses icon as display name when present', () => {
    const { getProjectDisplayName } = useProject();

    expect(getProjectDisplayName({ ...project, icon: 'Z' })).toBe('Z');
  });

  it('falls back to uppercase first letter for display name', () => {
    const { getProjectDisplayName } = useProject();

    expect(getProjectDisplayName(project)).toBe('A');
  });

  it('detects favicon icons and extracts the path', () => {
    const { isFaviconIcon, getFaviconPath } = useProject();

    expect(isFaviconIcon('favicon:assets/icon.png')).toBe(true);
    expect(isFaviconIcon('plain-icon')).toBe(false);
    expect(getFaviconPath('favicon:assets/icon.png')).toBe('assets/icon.png');
  });

  it('renders favicon icon metadata', () => {
    const { renderProjectIconContent } = useProject();

    expect(renderProjectIconContent({ ...project, icon: 'favicon:assets/icon.png' })).toEqual({
      type: 'image',
      src: '/api/files/raw?relativePath=assets%2Ficon.png&project_id=1',
    });
  });

  it('renders text icon metadata', () => {
    const { renderProjectIconContent } = useProject();

    expect(renderProjectIconContent(project)).toEqual({
      type: 'text',
      text: 'A',
    });
  });

  it('opens color picker beside the clicked element', () => {
    const { openColorPicker } = useProject();
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();
    const currentTarget = {
      getBoundingClientRect: () => ({ left: 100, right: 140, top: 50 }),
    } as HTMLElement;

    openColorPicker(
      {
        preventDefault,
        stopPropagation,
        currentTarget,
      } as unknown as MouseEvent,
      42
    );

    expect(preventDefault).toHaveBeenCalled();
    expect(stopPropagation).toHaveBeenCalled();
    expect(appStore.colorPickerOpen()).toBe(true);
    expect(appStore.colorPickerProjectId()).toBe(42);
    expect(appStore.colorPickerPosition()).toEqual({ x: 148, y: 50 });
  });

  it('repositions color picker to stay within viewport', () => {
    const { openColorPicker } = useProject();
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 360,
    });

    openColorPicker(
      {
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        currentTarget: {
          getBoundingClientRect: () => ({ left: 220, right: 260, top: 240 }),
        } as HTMLElement,
      } as unknown as MouseEvent,
      7
    );

    expect(appStore.colorPickerPosition()).toEqual({ x: 8, y: 240 });
  });

  it('opens color picker from explicit coordinates', () => {
    const { openColorPickerAt } = useProject();

    openColorPickerAt(9, { left: 32, right: 72, top: 44 });

    expect(appStore.colorPickerOpen()).toBe(true);
    expect(appStore.colorPickerProjectId()).toBe(9);
    expect(appStore.colorPickerPosition()).toEqual({ x: 80, y: 44 });
  });

  it('clamps explicit color picker coordinates within the viewport', () => {
    const { openColorPickerAt } = useProject();
    Object.defineProperty(window, 'innerWidth', {
      writable: true,
      configurable: true,
      value: 320,
    });

    openColorPickerAt(9, { left: 220, right: 260, top: 260 });

    expect(appStore.colorPickerPosition()).toEqual({ x: 8, y: 260 });
  });

  it('returns false when switching projects is cancelled by dirty editor confirmation', async () => {
    const { switchProject } = useProject();
    const targetProject = { ...project, id: 2, name: 'beta' };
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    editorStore.initialize('old');
    editorStore.setDirty(true);

    appStore.setActiveTab('edit');
    projectStore.setActiveProject(project);

    await expect(switchProject(targetProject)).resolves.toBe(false);
    expect(projectStore.state.activeProject).toEqual(project);
    expect(editorStore.originalContent()).toBe('old');
    expect(editorStore.isDirty()).toBe(true);
  });

  it('keeps the current file visible and commits only the latest project switch', async () => {
    vi.useFakeTimers();
    try {
      let resolveOlder!: (tree: FileNode[]) => void;
      const older = new Promise<FileNode[]>((resolve) => {
        resolveOlder = resolve;
      });
      const beta = { ...project, id: 2, name: 'beta' };
      const gamma = { ...project, id: 3, name: 'gamma' };
      const currentFile = { path: 'README.md', fileName: 'README.md', content: '# Alpha' };
      vi.mocked(api.getFileTree)
        .mockReturnValueOnce(older)
        .mockResolvedValueOnce([]);
      projectStore.setActiveProject(project);
      fileStore.setCurrentFile(currentFile);
      const { openingProject, switchProject } = useProject();

      const first = switchProject(beta, false);
      expect(openingProject()).toBeNull();
      vi.advanceTimersByTime(150);
      expect(openingProject()).toEqual(beta);
      expect(fileStore.currentFile()).toEqual(currentFile);
      expect(fileStore.loading()).toBe(false);

      const second = switchProject(gamma, false);
      await expect(second).resolves.toBe(true);
      resolveOlder([{ id: 'wrong.md', name: 'wrong.md', path: 'wrong.md', isFolder: false }]);
      await expect(first).resolves.toBe(false);
      expect(openingProject()).toBeNull();
      expect(projectStore.state.activeProject).toEqual(gamma);
      expect(fileStore.fileTree()).toEqual([]);
      expect(fileStore.currentFile()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves a dirty current file while refreshing the tree', async () => {
    const currentFile = {
      content: 'local edits',
      fileName: 'README.md',
      path: 'README.md',
    };
    vi.mocked(api.getFileTree).mockResolvedValue([
      { id: 'README.md', name: 'README.md', path: 'README.md', isFolder: false },
    ]);
    projectStore.setActiveProject(project);
    fileStore.setCurrentFile(currentFile);
    editorStore.initialize(currentFile.content);
    editorStore.setDirty(true);

    const result = await useProject().refreshProject({
      expectedProjectId: project.id,
      preserveDirtyFile: true,
    });

    expect(result.status).toBe('current-file-preserved');
    expect(fileStore.currentFile()).toEqual(currentFile);
    expect(api.getFileContent).not.toHaveBeenCalled();
  });

  it('closes the current file when refresh finds it was deleted', async () => {
    vi.mocked(api.getFileTree).mockResolvedValue([]);
    projectStore.setActiveProject(project);
    fileStore.setCurrentFile({
      content: 'old content',
      fileName: 'deleted.md',
      path: 'deleted.md',
    });

    const result = await useProject().refreshProject({
      expectedProjectId: project.id,
      preserveDirtyFile: true,
    });

    expect(result.status).toBe('current-file-closed');
    expect(fileStore.currentFile()).toBeNull();
  });

  it('preserves dirty content when pull deleted the current file', async () => {
    const currentFile = {
      content: 'unsaved content',
      fileName: 'deleted.md',
      path: 'deleted.md',
    };
    vi.mocked(api.getFileTree).mockResolvedValue([]);
    projectStore.setActiveProject(project);
    fileStore.setCurrentFile(currentFile);
    editorStore.initialize(currentFile.content);
    editorStore.setDirty(true);

    const result = await useProject().refreshProject({
      expectedProjectId: project.id,
      preserveDirtyFile: true,
    });

    expect(result.status).toBe('current-file-preserved');
    expect(fileStore.currentFile()).toEqual(currentFile);
    expect(editorStore.isDirty()).toBe(true);
  });

  it('closes the color-picker target project, not the active project', async () => {
    const active: Project = { id: 1, name: 'alpha', path: '/workspace/alpha' };
    const target: Project = { id: 2, name: 'beta', path: '/workspace/beta' };
    projectStore.setProjects([active, target]);
    projectStore.setActiveProject(active);
    appStore.openColorPicker(target.id, 0, 0);

    await useProject().closeColorPickerProject();

    expect(api.closeProject).toHaveBeenCalledWith(target.id);
    expect(api.closeProject).not.toHaveBeenCalledWith(active.id);
    expect(projectStore.state.projects.map((p) => p.id)).toEqual([active.id]);
  });

  it('does nothing when the color picker has no target project', async () => {
    projectStore.setProjects([project]);
    appStore.closeColorPicker();

    await useProject().closeColorPickerProject();

    expect(api.closeProject).not.toHaveBeenCalled();
    expect(projectStore.state.projects.map((p) => p.id)).toEqual([project.id]);
  });
});
