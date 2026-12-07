import { batch, createSignal } from 'solid-js';
import { api } from '../services/api';
import { projectStore } from '../stores/projectStore';
import { fileStore } from '../stores/fileStore';
import { editorStore } from '../stores/editorStore';
import { appStore } from '../stores/appStore';
import { diffStore } from '../stores/diffStore';
import { openProjectStore } from '../stores/openProjectStore';
import { navigateToProject, navigateToHome } from '../utils/router';
import { settingsStore } from '../stores/settingsStore';
import type { Project } from '../types';
import type { RecentProject } from '../types/openProject';
import { getFaviconPath, getProjectDisplayName, getProjectIconContent, isFaviconIcon } from '../utils/projectIcon';

export type ProjectRefreshStatus =
  | 'refreshed'
  | 'current-file-preserved'
  | 'current-file-closed'
  | 'skipped'
  | 'failed';

export interface ProjectRefreshResult {
  status: ProjectRefreshStatus;
  error?: string;
}

interface ProjectRefreshOptions {
  expectedProjectId?: number;
  preserveDirtyFile?: boolean;
}

export const useProject = (onSwitchError?: (message: string) => void) => {
  const [openingProject, setOpeningProject] = createSignal<Project | null>(null);
  let pendingSwitch: { projectId: number } | null = null;
  let openingTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelProjectSwitch = () => {
    pendingSwitch = null;
    clearTimeout(openingTimer);
    setOpeningProject(null);
  };

  const getColorPickerPosition = (rect: Pick<DOMRect, 'left' | 'right' | 'top'>) => {
    const x = rect.right + 8;
    const y = rect.top;

    const pickerWidth = 280;
    const viewportPadding = 8;
    const maxX = Math.max(viewportPadding, window.innerWidth - pickerWidth - viewportPadding);
    const nextX = x + pickerWidth > window.innerWidth - viewportPadding
      ? rect.left - pickerWidth - 8
      : x;
    const nextY = Math.max(viewportPadding, y);

    return {
      x: Math.min(Math.max(nextX, viewportPadding), maxX),
      y: nextY,
    };
  };

  const confirmDiscardIfDirty = (): boolean => {
    if (editorStore.isDirty() && appStore.activeTab() === 'edit') {
      const confirmed = confirm('You have unsaved changes. Do you want to continue?');
      if (!confirmed) {
        return false;
      }
      editorStore.discardChanges();
    }
    return true;
  };

  const switchProject = async (project: Project, updateUrl: boolean = true): Promise<boolean> => {
    if (!confirmDiscardIfDirty()) return false;

    const request = { projectId: project.id };
    pendingSwitch = request;
    clearTimeout(openingTimer);
    if (openingProject()) {
      setOpeningProject(project);
    } else {
      openingTimer = setTimeout(() => setOpeningProject(project), 150);
    }

    try {
      const tree = await api.getFileTree(project.id);
      if (pendingSwitch !== request) return false;

      batch(() => {
        projectStore.setActiveProject(project);
        fileStore.setFileTree(tree);
        diffStore.reset();
        fileStore.closeFile();
        fileStore.finishLoading();
        editorStore.reset();
        if (updateUrl) navigateToProject(project.id);
        cancelProjectSwitch();
      });
      return true;
    } catch (error) {
      if (pendingSwitch === request) {
        console.error('Failed to load file tree:', error);
        onSwitchError?.(`Couldn't open “${project.name}”. Select the project to try again.`);
      }
      return false;
    } finally {
      if (pendingSwitch === request) cancelProjectSwitch();
    }
  };

  const closeProject = async (projectId: number) => {
    if (!confirmDiscardIfDirty()) return;

    const isActiveProject = projectStore.state.activeProject?.id === projectId;

    try {
      await api.closeProject(projectId);
      if (pendingSwitch?.projectId === projectId) cancelProjectSwitch();
      projectStore.removeProject(projectId);
      
      if (isActiveProject && !projectStore.state.activeProject) {
        fileStore.closeFile();
        fileStore.setFileTree([]);
        fileStore.finishLoading();
        if (pendingSwitch) return;

        const remainingProjects = projectStore.state.projects;
        if (remainingProjects.length > 0) {
          await switchProject(remainingProjects[0]);
        } else {
          navigateToHome();
        }
      }
    } catch (error) {
      console.error('Failed to close project:', error);
    }
  };

  const closeColorPickerProject = async () => {
    const projectId = appStore.colorPickerProjectId();
    if (projectId == null) return;
    await closeProject(projectId);
  };

  const openProject = () => {
    appStore.openOpenProjectDialog();
  };

  const closeOpenProjectDialog = () => {
    appStore.closeOpenProjectDialog();
  };

  const handleProjectOpened = async (recentProject: RecentProject) => {
    appStore.closeOpenProjectDialog();
    
    try {
      const project: Project = {
        id: parseInt(recentProject.id, 10),
        name: recentProject.name,
        path: recentProject.path,
        color: recentProject.color,
      };
      
      const existingProject = projectStore.state.projects.find(p => p.id === project.id);
      if (!existingProject) {
        projectStore.addProject(project);
      }
      
      const switched = await switchProject(project);
      if (switched) {
        openProjectStore.addRecentProject(recentProject);
      }
    } catch (error) {
      console.error('Failed to open project:', error);
      alert('Failed to open project. Please check the path and try again.');
    }
  };

  const refreshProject = async (
    options: ProjectRefreshOptions = {}
  ): Promise<ProjectRefreshResult> => {
    const project = projectStore.state.activeProject;
    if (!project || (options.expectedProjectId && project.id !== options.expectedProjectId)) {
      return { status: 'skipped' };
    }

    fileStore.startLoading();
    try {
      const tree = await api.getFileTree(project.id);

      if (projectStore.state.activeProject?.id !== project.id) {
        return { status: 'skipped' };
      }

      fileStore.setFileTree(tree);

      const file = fileStore.currentFile();
      if (file) {
        if (options.preserveDirtyFile && editorStore.isDirty()) {
          return { status: 'current-file-preserved' };
        }

        if (!fileStore.findNodeByPath(file.path)) {
          fileStore.closeFile();
          editorStore.reset();
          diffStore.reset();
          return { status: 'current-file-closed' };
        }

        const content = await api.getFileContent(file.path, project.id);

        if (
          projectStore.state.activeProject?.id !== project.id ||
          fileStore.currentFile()?.path !== file.path
        ) {
          return { status: 'skipped' };
        }

        if (options.preserveDirtyFile && editorStore.isDirty()) {
          return { status: 'current-file-preserved' };
        }

        fileStore.setCurrentFile(content);
        editorStore.initialize(content.content);
      }
      return { status: 'refreshed' };
    } catch (error) {
      console.error('Failed to refresh:', error);
      return {
        status: 'failed',
        error: error instanceof Error ? error.message : 'Unknown refresh error',
      };
    } finally {
      const activeProjectId = projectStore.state.activeProject?.id;
      if (!activeProjectId || activeProjectId === project.id) {
        fileStore.finishLoading();
      }
    }
  };

  const updateProjectColor = async (color: string) => {
    const projectId = appStore.colorPickerProjectId();
    if (!projectId) return;

    try {
      await api.updateProjectColor(projectId, color);
      projectStore.updateProject(projectId, { color });
      
      if (projectStore.state.activeProject?.id === projectId) {
        projectStore.setActiveProject({
          ...projectStore.state.activeProject,
          color,
        });
      }
    } catch (error) {
      console.error('Failed to update project color:', error);
    }
    
    appStore.closeColorPicker();
  };

  const openColorPicker = (e: MouseEvent, projectId: number) => {
    e.preventDefault();
    e.stopPropagation();

    const position = getColorPickerPosition((e.currentTarget as HTMLElement).getBoundingClientRect());
    appStore.openColorPicker(projectId, position.x, position.y);
  };

  const openColorPickerAt = (projectId: number, rect: Pick<DOMRect, 'left' | 'right' | 'top'>) => {
    const position = getColorPickerPosition(rect);
    appStore.openColorPicker(projectId, position.x, position.y);
  };

  const saveProjectEdit = async (project: Project) => {
    try {
      const updatedProject = await api.updateProject(project.id, {
        name: project.name,
        color: project.color,
        icon: project.icon,
      });
      
      projectStore.updateProject(project.id, updatedProject);
      
      if (projectStore.state.activeProject?.id === updatedProject.id) {
        projectStore.setActiveProject(updatedProject);
      }
    } catch (error) {
      console.error('Failed to update project:', error);
      alert('Failed to update project');
    }
    
    appStore.closeProjectEditDialog();
  };

  const getColorStyle = (project: Project): Record<string, string> => {
    return project.color ? { background: project.color } : {};
  };

  const renderProjectIconContent = (project: Project) => {
    return getProjectIconContent(project);
  };

  return {
    confirmDiscardIfDirty,
    switchProject,
    openingProject,
    cancelProjectSwitch,
    closeProject,
    closeColorPickerProject,
    openProject,
    closeOpenProjectDialog,
    handleProjectOpened,
    refreshProject,
    updateProjectColor,
    openColorPicker,
    openColorPickerAt,
    saveProjectEdit,
    getColorStyle,
    getProjectDisplayName,
    isFaviconIcon,
    getFaviconPath,
    renderProjectIconContent,
  };
};

export default useProject;
