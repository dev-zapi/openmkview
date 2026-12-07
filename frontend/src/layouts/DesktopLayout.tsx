import { Component, type JSX } from 'solid-js';
import GitPanel from '../components/GitPanel';
import ActivityBar from '../components/ActivityBar';
import SidebarPane from '../components/SidebarPane';
import MainPane from '../components/MainPane';
import type { Project, FileContent, FileType, Heading, FileNode } from '../types';
import type { Settings, ThemeMode, ThemeType } from '../types/app';
import type { TabType } from '../components/markdown-header';
import type { RemoteGitAction } from '../utils/gitPanel';

interface DesktopLayoutProps {
  projects: Project[];
  activeProject: Project | null;
  menuTargetProject: Project | null;
  themeMode: ThemeMode;
  currentFile: FileContent | null;
  currentFileType: FileType;
  imagePreviewUrl: string | null;
  imageFileName: string;
  activeTab: TabType;
  outlineOpen: boolean;
  annotationColumnOpen: boolean;
  headings: Heading[];
  loading: boolean;
  openingProject?: Project | null;
  initialContent: string;
  isDirty: boolean;
  saving: boolean;
  settings: Settings;
  theme: ThemeType;
  markdownStyle: Record<string, string>;
  isSearchOpen: boolean;
  searchQuery: string;
  searchResultCount: number;
  currentSearchResult: number;
  searchRequestKey: number;
  fileTree: FileNode[];
  sidebarOpen: boolean;
  sidebarWidth: number;
  sidebarTransition: string;
  gitPanelOpen: boolean;
  outlineWidth: number;
  outlineTransition: string;
  annotationColumnWidth: number;
  annotationColumnTransition: string;
  gitOperation?: RemoteGitAction;
  gitUnavailable: boolean;
  pullDisabled: boolean;
  onOutlineStartDragging: (event: MouseEvent) => void;
  onAnnotationColumnStartDragging: (event: MouseEvent) => void;
  onProjectClick: (project: Project) => void;
  onProjectContextMenu: (event: MouseEvent, projectId: number) => void;
  onOpenProject: () => void;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onOpenTrash: () => void;
  onOpenSettings: () => void;
  renderProjectIcon: (project: Project) => JSX.Element;
  getProjectStyle: (project: Project) => Record<string, string>;
  onRefreshProject: () => void;
  onGitAction: (action: RemoteGitAction) => Promise<boolean>;
  onEditProject: () => void;
  onCloseProject: () => void;
  onFileClick: (path: string, relativePath: string) => void;
  onDelete: (node: FileNode) => void;
  onCopyPath: (node: FileNode) => void;
  onRename: (node: FileNode) => void;
  onStartDragging: () => void;
  onTabChange: (tab: TabType) => void;
  onOutlineToggle: () => void;
  onAnnotationColumnToggle: () => void;
  onSearchClick: () => void;
  onSearchClose: () => void;
  onSearchQueryChange: (query: string) => void;
  onSearchNext: () => void;
  onSearchPrev: () => void;
  onSearchResultsChange: (count: number) => void;
  onHeadingsExtracted: (headings: Heading[]) => void;
  onDirtyChange: (isDirty: boolean) => void;
  registerContentGetter: (getter: () => string) => void;
  onSave: () => void;
  onCloseDiff: () => void;
  onCloseOutline: () => void;
  onCloseAnnotationColumn: () => void;
  onCloseGitPanel: () => void;
  onFileOpen?: (path: string) => void;
}

export const DesktopLayout: Component<DesktopLayoutProps> = (props) => {
  return (
    <div class="app-container">
      <ActivityBar
        projects={props.projects}
        activeProject={props.activeProject}
        menuTargetProject={props.menuTargetProject}
        themeMode={props.themeMode}
        sidebarOpen={props.sidebarOpen}
        onToggleSidebar={props.onToggleSidebar}
        onProjectClick={props.onProjectClick}
        onProjectContextMenu={props.onProjectContextMenu}
        onOpenProject={props.onOpenProject}
        onToggleTheme={props.onToggleTheme}
        onOpenTrash={props.onOpenTrash}
        onOpenSettings={props.onOpenSettings}
        renderProjectIcon={props.renderProjectIcon}
        getProjectStyle={props.getProjectStyle}
      />

      <SidebarPane
        project={props.activeProject}
        nodes={props.fileTree}
        openingProjectName={props.openingProject?.name}
        open={props.sidebarOpen}
        sidebarWidth={props.sidebarWidth}
        transition={props.sidebarTransition}
        gitOperation={props.gitOperation}
        gitUnavailable={props.gitUnavailable}
        pullDisabled={props.pullDisabled}
        onRefresh={props.onRefreshProject}
        onGitAction={props.onGitAction}
        onEdit={props.onEditProject}
        onCloseProject={props.onCloseProject}
        onFileClick={props.onFileClick}
        onDelete={props.onDelete}
        onCopyPath={props.onCopyPath}
        onRename={props.onRename}
        onStartDragging={props.onStartDragging}
        onCollapse={props.onToggleSidebar}
      />

      <MainPane
        currentFile={props.currentFile}
        currentFileType={props.currentFileType}
        imagePreviewUrl={props.imagePreviewUrl}
        imageFileName={props.imageFileName}
        activeTab={props.activeTab}
        isOutlineOpen={props.outlineOpen}
        outlineCount={props.headings.length}
        isAnnotationColumnOpen={props.annotationColumnOpen}
        headings={props.headings}
        loading={props.loading}
        openingProjectName={props.sidebarOpen && props.activeProject ? undefined : props.openingProject?.name}
        activeProjectId={props.activeProject?.id}
        initialContent={props.initialContent}
        isDirty={props.isDirty}
        saving={props.saving}
        settings={props.settings}
        theme={props.theme}
        markdownStyle={props.markdownStyle}
        isSearchOpen={props.isSearchOpen}
        searchQuery={props.searchQuery}
        searchResultCount={props.searchResultCount}
        currentSearchResult={props.currentSearchResult}
        searchRequestKey={props.searchRequestKey}
        diffMode="split"
        welcomeMessage={'Click "Open Project" or the + button on the left to start'}
        applyFadeClass={true}
        outlineWidth={props.outlineWidth}
        outlineTransition={props.outlineTransition}
        onOutlineStartDragging={props.onOutlineStartDragging}
        annotationColumnWidth={props.annotationColumnWidth}
        annotationColumnTransition={props.annotationColumnTransition}
        onAnnotationColumnStartDragging={props.onAnnotationColumnStartDragging}
        onTabChange={props.onTabChange}
        onOutlineToggle={props.onOutlineToggle}
        onAnnotationColumnToggle={props.onAnnotationColumnToggle}
        onSearchClick={props.onSearchClick}
        onSearchClose={props.onSearchClose}
        onSearchQueryChange={props.onSearchQueryChange}
        onSearchNext={props.onSearchNext}
        onSearchPrev={props.onSearchPrev}
        onSearchResultsChange={props.onSearchResultsChange}
        onHeadingsExtracted={props.onHeadingsExtracted}
        onDirtyChange={props.onDirtyChange}
        registerContentGetter={props.registerContentGetter}
        onSave={props.onSave}
        onCloseDiff={props.onCloseDiff}
        onCloseOutline={props.onCloseOutline}
        onCloseAnnotationColumn={props.onCloseAnnotationColumn}
        onFileOpen={props.onFileOpen}
      />

      <GitPanel
        projectId={props.activeProject?.id || 0}
        isOpen={props.gitPanelOpen}
        onClose={props.onCloseGitPanel}
      />
    </div>
  );
};

export default DesktopLayout;
