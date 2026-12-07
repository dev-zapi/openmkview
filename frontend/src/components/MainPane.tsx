import { Component, Show } from 'solid-js';
import { MarkdownHeader } from './markdown-header';
import { FileContentView } from './FileContentView';
import { ProjectSwitchStatus } from './ProjectSwitchStatus';
import OutlinePanel from './OutlinePanel';
import AnnotationColumn from './AnnotationColumn';
import { annotationStore } from '../stores/annotationStore';
import { useScrollSpy } from '../hooks/useScrollSpy';
import type { FileContent, FileType, Heading } from '../types';
import type { TabType } from './markdown-header';
import type { Settings, ThemeType } from '../types/app';

interface MainPaneProps {
  currentFile: FileContent | null;
  currentFileType: FileType;
  imagePreviewUrl: string | null;
  imageFileName: string;
  activeTab: TabType;
  isOutlineOpen: boolean;
  outlineCount: number;
  isAnnotationColumnOpen?: boolean;
  onAnnotationColumnToggle?: () => void;
  onCloseAnnotationColumn?: () => void;
  headings: Heading[];
  loading: boolean;
  openingProjectName?: string;
  activeProjectId?: number;
  initialContent: string;
  isDirty: boolean;
  saving: boolean;
  settings: Settings;
  theme: ThemeType;
  markdownStyle: Record<string, string>;
  diffMode: 'split' | 'unified';
  welcomeMessage: string;
  /** Heading for the empty state; defaults to the product name. */
  welcomeTitle?: string;
  /** Primary action shown under the empty-state message. */
  welcomeAction?: { label: string; onClick: () => void };
  applyFadeClass: boolean;
  isSearchOpen: boolean;
  searchQuery: string;
  searchResultCount: number;
  currentSearchResult: number;
  searchRequestKey: number;
  onTabChange: (tab: TabType) => void;
  onOutlineToggle: () => void;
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
  showHeader?: boolean;
  showOutline?: boolean;
  /** The mobile shell hosts the annotation column in its right drawer. */
  showAnnotationColumn?: boolean;
  outlineWidth: number;
  outlineTransition: string;
  onOutlineStartDragging: (event: MouseEvent) => void;
  annotationColumnWidth?: number;
  annotationColumnTransition?: string;
  onAnnotationColumnStartDragging?: (event: MouseEvent) => void;
  onFileOpen?: (path: string) => void;
}

export const MainPane: Component<MainPaneProps> = (props) => {
  const { activeHeadingId, lockForProgrammaticScroll } = useScrollSpy(
    () => props.headings,
    () => props.isOutlineOpen,
  );

  // The header floats over the pane (frosted glass); flag the scroll port so
  // it pads content below the bar. Matches the <Show> conditions below.
  const showDocumentHeader = () =>
    props.showHeader !== false &&
    (Boolean(props.currentFile) || Boolean(props.imagePreviewUrl && props.currentFileType === 'image'));

  return (
    <main class="main">
      <div class="main-left">
        <Show when={props.showHeader !== false && props.currentFile}>
          <MarkdownHeader
            fileName={props.currentFile!.fileName}
            lastModified={props.currentFile!.lastModified ? new Date(props.currentFile!.lastModified!) : undefined}
            fileSize={props.currentFile!.fileSize}
            activeTab={props.activeTab}
            isOutlineOpen={props.isOutlineOpen}
            outlineCount={props.outlineCount}
            annotationCount={annotationStore.annotations().length}
            isAnnotationColumnOpen={props.isAnnotationColumnOpen ?? false}
            content={props.currentFile!.content}
            fileType={props.currentFileType}
            binary={props.currentFile!.binary}
            isSearchOpen={props.isSearchOpen}
            searchQuery={props.searchQuery}
            searchResultCount={props.searchResultCount}
            currentSearchResult={props.currentSearchResult}
            onTabChange={props.onTabChange}
            onOutlineToggle={props.onOutlineToggle}
            annotationsVisible={annotationStore.visible()}
            onAnnotationsToggle={() => annotationStore.toggleVisible()}
            onAnnotationColumnToggle={props.onAnnotationColumnToggle}
            onSearchClick={props.onSearchClick}
            onSearchClose={props.onSearchClose}
            onSearchQueryChange={props.onSearchQueryChange}
            onSearchNext={props.onSearchNext}
            onSearchPrev={props.onSearchPrev}
            isDirty={props.isDirty}
          />
        </Show>

        <Show when={props.showHeader !== false && props.imagePreviewUrl && props.currentFileType === 'image'}>
          <MarkdownHeader
            fileName={props.imageFileName}
            activeTab={props.activeTab}
            isOutlineOpen={props.isOutlineOpen}
            outlineCount={0}
            content=""
            fileType="image"
            isSearchOpen={props.isSearchOpen}
            searchQuery={props.searchQuery}
            searchResultCount={props.searchResultCount}
            currentSearchResult={props.currentSearchResult}
            onTabChange={props.onTabChange}
            onOutlineToggle={props.onOutlineToggle}
            annotationsVisible={annotationStore.visible()}
            onAnnotationsToggle={() => annotationStore.toggleVisible()}
            onSearchClick={props.onSearchClick}
            onSearchClose={props.onSearchClose}
            onSearchQueryChange={props.onSearchQueryChange}
            onSearchNext={props.onSearchNext}
            onSearchPrev={props.onSearchPrev}
          />
        </Show>

        <div class="main-content" classList={{ 'has-glass-header': showDocumentHeader() }}>
          <Show when={props.openingProjectName}>
            {(name) => <ProjectSwitchStatus name={name()} compact />}
          </Show>

          <Show when={props.loading}>
            <div class="loading">Loading...</div>
          </Show>

          <div class="content-area">
            <div class="content-main">
              <FileContentView
                loading={props.loading}
                currentFile={props.currentFile}
                currentFileType={props.currentFileType}
                activeTab={props.activeTab}
                activeProjectId={props.activeProjectId}
                imagePreviewUrl={props.imagePreviewUrl}
                imageFileName={props.imageFileName}
                initialContent={props.initialContent}
                isDirty={props.isDirty}
                settings={props.settings}
                theme={props.theme}
                markdownStyle={props.markdownStyle}
                diffMode={props.diffMode}
                welcomeMessage={props.welcomeMessage}
                welcomeTitle={props.welcomeTitle}
                welcomeAction={props.welcomeAction}
                applyFadeClass={props.applyFadeClass}
                searchQuery={props.searchQuery}
                currentSearchResult={props.currentSearchResult}
                searchRequestKey={props.searchRequestKey}
                onSearchResultsChange={props.onSearchResultsChange}
                onHeadingsExtracted={props.onHeadingsExtracted}
                onDirtyChange={props.onDirtyChange}
                registerContentGetter={props.registerContentGetter}
                onSave={props.onSave}
                onCloseDiff={props.onCloseDiff}
                onFileOpen={props.onFileOpen}
              />
            </div>
          </div>
        </div>
      </div>

      <Show when={props.showOutline !== false}>
        <OutlinePanel
          headings={props.headings}
          isOpen={props.isOutlineOpen}
          onClose={props.onCloseOutline}
          outlineWidth={props.outlineWidth}
          transition={props.outlineTransition}
          onStartDragging={props.onOutlineStartDragging}
          activeHeadingId={activeHeadingId()}
          onProgrammaticScrollLock={lockForProgrammaticScroll}
        />
      </Show>

      <Show when={props.showAnnotationColumn !== false && props.currentFile && props.currentFileType === 'markdown'}>
        <AnnotationColumn
          isOpen={props.isAnnotationColumnOpen ?? false}
          onClose={props.onCloseAnnotationColumn ?? (() => {})}
          projectId={props.activeProjectId}
          currentFilePath={props.currentFile?.path ?? null}
          onOpenFile={props.onFileOpen}
          width={props.annotationColumnWidth}
          transition={props.annotationColumnTransition}
          onStartDragging={props.onAnnotationColumnStartDragging}
        />
      </Show>
    </main>
  );
};

export default MainPane;
