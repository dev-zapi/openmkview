import { Component, createSignal, createEffect, createMemo, onCleanup, onMount, untrack, For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { highlightCode, getHighlighter } from '../services/shikiService';
import { renderDiagram, type DiagramType } from '../services/diagramService';
import DiagramZoomModal from './DiagramZoomModal';
import ExpandedTableDialog from './ExpandedTableDialog';
import MarkdownImageDialog, { setupMarkdownImages } from './MarkdownImageDialog';
import type { ZoomDiagramSource } from '../services/diagramZoomService';
import type { Annotation, AnnotationAnchor, Heading } from '../types';
import { parseFrontmatter, hasFrontmatter } from '../utils/frontmatter';
import { escapeHtml, unescapeHtml } from '../utils/html';
import { generateHeadingId, isDiagramLanguage, encodeDiagramCode, decodeDiagramCode } from '../utils/markdown';
import { setActiveSearchMatch } from '../utils/searchHighlight';
import {
  assignBlockAnchors,
  ensureBlockMarkers,
  blockAnchorFrom,
  applySearchAndAnnotationHighlights,
  resolveOutdated,
  type RenderedBlock,
} from '../utils/annotationBlocks';
import { anchorFromSelection } from '../utils/selectionAnchor';
import { anchorExcerpt } from '../utils/anchorScoring';
import { resolveAnchor } from '../utils/anchorResolver';
import { createMarkdownPipeline, sanitizeMarkdownHtml } from '../utils/sanitizedMarkdown';
import { cloneExpandedTable } from '../utils/expandedTable';
import { annotationStore } from '../stores/annotationStore';
import AnnotationThread from './AnnotationThread';
import FrontmatterPanel from './FrontmatterPanel';

interface MarkdownViewProps {
  content: string;
  class?: string;
  theme?: 'light' | 'dark';
  onHeadingsExtracted?: (headings: Heading[]) => void;
  currentFilePath?: string;
  projectId?: number;
  searchQuery?: string;
  currentSearchResult?: number;
  onSearchResultsChange?: (count: number) => void;
  onFileOpen?: (path: string) => void;
}

const TOUCH_LONG_PRESS_MS = 500;
const TOUCH_LONG_PRESS_MOVE_TOLERANCE = 10;
const EXPAND_TABLE_BUTTON_SELECTOR = 'button[aria-label="Expand table"]';

const MarkdownView: Component<MarkdownViewProps> = (props) => {
  let containerRef: HTMLDivElement | undefined;
  let contentRef: HTMLDivElement | undefined;
  const [renderedHtml, setRenderedHtml] = createSignal<string>('');
  const [isRendering, setIsRendering] = createSignal(false);
  const [zoomModalOpen, setZoomModalOpen] = createSignal(false);
  const [zoomSource, setZoomSource] = createSignal<ZoomDiagramSource | null>(null);
  const [expandedTable, setExpandedTable] = createSignal<HTMLTableElement | null>(null);
  const [previewImage, setPreviewImage] = createSignal<{ image: HTMLImageElement; trigger: HTMLElement }>();
  const openImage = (image: HTMLImageElement, trigger: HTMLElement) => {
    if (!suppressClickAfterLongPress) setPreviewImage({ image, trigger });
  };
  let expandTableOrigin: HTMLButtonElement | undefined;
  let expandTableOriginOrdinal = -1;
  let expandTableDocumentIdentity: string | undefined;
  let searchMatches: HTMLElement[] = [];
  let renderTimer: ReturnType<typeof setTimeout> | undefined;

  /** File/document identity; visual-only props are intentionally excluded. */
  const documentIdentity = () =>
    [props.projectId ?? '', props.currentFilePath ?? '', props.content].join('\u0000');

  /** Stable position of an Expand action among the body's table actions. */
  const expandButtonOrdinal = (button: HTMLButtonElement): number => {
    if (!contentRef) return -1;
    return Array.from(
      contentRef.querySelectorAll<HTMLButtonElement>(EXPAND_TABLE_BUTTON_SELECTOR),
    ).indexOf(button);
  };

  /** Opens a detached read-only copy so later body renders cannot stale it. */
  const openExpandedTable = (source: HTMLTableElement, origin: HTMLButtonElement) => {
    expandTableOrigin = origin;
    expandTableOriginOrdinal = expandButtonOrdinal(origin);
    expandTableDocumentIdentity = documentIdentity();
    setExpandedTable(cloneExpandedTable(source));
  };

  /**
   * Ordinary dismissal restores focus. A visual-only rerender replaces the
   * originating button with a new node, so fall back to the action at the same
   * table/action ordinal. A document change owns focus instead.
   */
  const closeExpandedTableRestoringFocus = () => {
    const origin = expandTableOrigin;
    const originOrdinal = expandTableOriginOrdinal;
    const originDocumentIdentity = expandTableDocumentIdentity;
    expandTableOrigin = undefined;
    expandTableOriginOrdinal = -1;
    expandTableDocumentIdentity = undefined;
    setExpandedTable(null);

    queueMicrotask(() => {
      // Stale content must not redirect focus to a detached or replacement node.
      if (documentIdentity() !== originDocumentIdentity) return;
      if (origin?.isConnected) {
        origin.focus();
        return;
      }
      if (!contentRef || originOrdinal < 0) return;
      contentRef.querySelectorAll<HTMLButtonElement>(EXPAND_TABLE_BUTTON_SELECTOR)[
        originOrdinal
      ]?.focus();
    });
  };

  /**
   * Navigation and stale-content dismissal must not return focus: the origin
   * may be gone, and focus belongs to the destination or the remaining UI.
   */
  const closeExpandedTableWithoutFocus = () => {
    expandTableOrigin = undefined;
    expandTableOriginOrdinal = -1;
    expandTableDocumentIdentity = undefined;
    setExpandedTable(null);
  };

  const openFileFromExpandedTable = (path: string) => {
    closeExpandedTableWithoutFocus();
    props.onFileOpen?.(path);
  };

  /** Closes the dialog, then reveals the in-document target in the Markdown body. */
  const navigateFromExpandedTable = (hash: string) => {
    closeExpandedTableWithoutFocus();
    if (!contentRef) return;

    let id = hash;
    try {
      id = decodeURIComponent(hash);
    } catch {
      id = hash;
    }

    if (!id) {
      if (typeof contentRef.scrollIntoView === 'function') {
        contentRef.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return;
    }

    // Search inside the body only: the dialog's detached copy may share ids.
    const target = Array.from(contentRef.querySelectorAll<HTMLElement>('[id]')).find(
      (element) => element.id === id,
    );
    if (!target) return;

    revealTarget(target);
  };

  // A different file or document body must never leave a stale copy open.
  // Theme and other visual-only changes are intentionally not part of this
  // identity, so the open dialog keeps tracking the live styling context.
  let lastDocumentIdentity: string | undefined;
  createEffect(() => {
    const identity = documentIdentity();
    if (lastDocumentIdentity === undefined) {
      lastDocumentIdentity = identity;
      return;
    }
    if (identity === lastDocumentIdentity) return;
    lastDocumentIdentity = identity;
    setPreviewImage(undefined);
    if (untrack(expandedTable)) closeExpandedTableWithoutFocus();
  });

  interface ComposerPanel {
    mode: 'composer';
    anchor: AnnotationAnchor;
    excerpt: string;
    left: number;
    top: number;
  }

  interface ViewerPanel {
    mode: 'view';
    annotation: Annotation;
    left: number;
    top: number;
  }

  interface ChooserPanel {
    mode: 'chooser';
    annotations: Annotation[];
    left: number;
    top: number;
  }

  interface SelectionCapture {
    anchor: AnnotationAnchor;
    excerpt: string;
    left: number;
    top: number;
  }

  type AnnotationPanel = ComposerPanel | ViewerPanel | ChooserPanel;

  const [panel, setPanel] = createSignal<AnnotationPanel | null>(null);
  const [selectionCapture, setSelectionCapture] =
    createSignal<SelectionCapture | null>(null);
  const [composerBody, setComposerBody] = createSignal('');
  const [savingAnnotation, setSavingAnnotation] = createSignal(false);
  const [annotationError, setAnnotationError] = createSignal<string | null>(null);
  let panelRef: HTMLDivElement | undefined;
  let renderedBlocks = new Map<string, RenderedBlock>();
  let renderedBlockList: RenderedBlock[] = [];
  let blockAttachments = new Map<string, Annotation[]>();
  let longPressTimer: ReturnType<typeof setTimeout> | undefined;
  let longPressStartX = 0;
  let longPressStartY = 0;
  let longPressElement: HTMLElement | undefined;
  // The browser still emits a synthetic click after a touch long-press; it
  // must not immediately reopen the popover over the composer.
  let suppressClickAfterLongPress = false;

  const panelPosition = (rect: DOMRect): { left: number; top: number } => {
    const width = 320;
    let left = rect.right + 8;
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, rect.left - width - 8);
    }
    // Reserve room for the whole popover: long threads must not push their
    // actions below the viewport. Mirrors the CSS max-height bound.
    const popoverHeight = Math.min(480, window.innerHeight * 0.6);
    const maxTop = Math.max(8, window.innerHeight - popoverHeight - 16);
    const top = Math.max(8, Math.min(rect.top, maxTop));
    return { left, top };
  };

  const openComposer = (anchor: AnnotationAnchor, excerpt: string, rect: DOMRect) => {
    const position = panelPosition(rect);
    setSelectionCapture(null);
    setComposerBody('');
    setAnnotationError(null);
    setPanel({ mode: 'composer', anchor, excerpt, ...position });
  };

  const openViewer = (annotation: Annotation, rect: DOMRect) => {
    const position = panelPosition(rect);
    setAnnotationError(null);
    setPanel({ mode: 'view', annotation, ...position });
  };

  const openChooser = (annotations: Annotation[], rect: DOMRect) => {
    const position = panelPosition(rect);
    setAnnotationError(null);
    setPanel({ mode: 'chooser', annotations, ...position });
  };

  /** Opens the only annotation directly, or a chooser when several match. */
  const openAnnotations = (annotations: Annotation[], rect: DOMRect) => {
    if (annotations.length === 0) return false;
    if (annotations.length === 1) openViewer(annotations[0], rect);
    else openChooser(annotations, rect);
    return true;
  };

  const saveAnnotation = async () => {
    const current = panel();
    const projectId = props.projectId;
    const relativePath = props.currentFilePath;
    if (!current || current.mode !== 'composer' || !projectId || !relativePath) return;

    const body = composerBody().trim();
    if (!body) {
      setAnnotationError('Write a note before saving.');
      return;
    }

    setSavingAnnotation(true);
    setAnnotationError(null);
    try {
      await annotationStore.create(projectId, relativePath, current.anchor, body);
      setPanel(null);
      setComposerBody('');
    } catch (error) {
      setAnnotationError(error instanceof Error ? error.message : 'Failed to save annotation');
    } finally {
      setSavingAnnotation(false);
    }
  };

  /** Completes manual re-anchoring from a fresh Preview text selection. */
  const completeReanchor = async (annotationId: number, anchor: AnnotationAnchor) => {
    // The armed target must still belong to the file currently on screen;
    // otherwise a file switch could write this selection onto another file's
    // annotation (whose relative_path would remain unchanged).
    const belongs = annotationStore
      .annotations()
      .some((annotation) => annotation.id === annotationId);
    if (!belongs) {
      annotationStore.cancelReanchor();
      setSelectionCapture(null);
      return;
    }

    setSavingAnnotation(true);
    setSelectionCapture(null);
    try {
      await annotationStore.reanchor(annotationId, anchor);
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      alert(error instanceof Error ? error.message : 'Failed to re-anchor annotation');
    } finally {
      setSavingAnnotation(false);
    }
  };

  const isReanchoring = () => annotationStore.reanchorTarget() !== null;

  const openAnnotationById = (id: number, rect: DOMRect) => {
    const annotation = annotationStore
      .annotations()
      .find((candidate) => candidate.id === id);
    if (annotation) openViewer(annotation, rect);
  };

  /**
   * The desktop shell scrolls `.content-main`, the mobile shell scrolls its
   * wrapper. Pick the nearest ancestor that can actually scroll so column
   * jumps land in view on both layouts.
   */
  const findScrollableAncestor = (node: HTMLElement): HTMLElement | null => {
    let current: HTMLElement | null = node;
    while (current) {
      if (
        current.scrollHeight > current.clientHeight + 1 &&
        /(auto|scroll|overlay)/.test(getComputedStyle(current).overflowY)
      ) {
        return current;
      }
      current = current.parentElement;
    }
    return null;
  };

  /**
   * Scrolls the nearest scrollable ancestor so `target` is in view, then makes
   * it the focus target. Shared by in-document navigation paths.
   */
  const revealTarget = (target: HTMLElement, scrollTarget: HTMLElement = target) => {
    const scroller = findScrollableAncestor(scrollTarget);
    if (scroller && typeof scroller.scrollTo === 'function') {
      const rect = target.getBoundingClientRect();
      const containerRect = scroller.getBoundingClientRect();
      const offsetTop = Math.max(0, rect.top - containerRect.top + scroller.scrollTop - 60);
      scroller.scrollTo({ top: offsetTop, behavior: 'smooth' });
    } else if (typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  };

  const onContentClick = (event: MouseEvent) => {
    // A click synthesized right after a touch long-press belongs to that
    // gesture; the composer it opened must stay the active surface.
    if (suppressClickAfterLongPress) {
      suppressClickAfterLongPress = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (!contentRef) return;
    // Pure-reading mode: no markers or highlights exist, so annotation
    // interactions are off while ordinary links/copy/etc keep working.
    if (!annotationStore.visible()) return;

    const target = event.target as HTMLElement | null;
    if (!target) return;

    const textHighlight = target.closest(
      'mark[data-annotation-id]'
    ) as HTMLElement | null;
    if (textHighlight) {
      event.preventDefault();
      event.stopPropagation();
      openAnnotationById(
        Number(textHighlight.getAttribute('data-annotation-id')),
        textHighlight.getBoundingClientRect()
      );
      return;
    }

    const marker = target.closest('.annotation-marker') as HTMLElement | null;
    if (marker) {
      event.preventDefault();
      event.stopPropagation();
      const blockElement = marker.closest('.annotation-block') as HTMLElement | null;
      const blockId = blockElement?.getAttribute('data-block-id');
      const block = blockId ? renderedBlocks.get(blockId) : undefined;
      if (!blockElement || !block) return;

      // Multiple annotations may share a block; the render pass lists them so
      // the chooser can disambiguate instead of opening an arbitrary thread.
      const annotations = blockAttachments.get(block.model.id) ?? [];
      if (annotations.length > 0) {
        openAnnotations(annotations, marker.getBoundingClientRect());
      } else {
        openComposer(
          blockAnchorFrom(block),
          block.model.text,
          marker.getBoundingClientRect()
        );
      }
      return;
    }

    // Preserve ordinary in-document interactions inside a highlighted block.
    if (target.closest('a, button, input, textarea, select, .code-block-header')) return;

    const blockElement = target.closest('.annotation-block') as HTMLElement | null;
    if (!blockElement || !blockElement.classList.contains('annotation-highlighted')) return;

    // Multiple annotations on one block are listed by the render pass; the
    // chooser consumes that list instead of silently opening an arbitrary one.
    const ids = (
      blockElement.getAttribute('data-annotation-ids') ??
      blockElement.getAttribute('data-annotation-id') ??
      ''
    )
      .split(',')
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value) && value > 0);
    const annotations = ids
      .map((id) =>
        annotationStore.annotations().find((candidate) => candidate.id === id)
      )
      .filter((candidate): candidate is Annotation => Boolean(candidate));
    if (annotations.length === 0) return;

    event.preventDefault();
    // Anchor to the rail marker when it is positioned: a full-width block
    // rect would swing the popover across the sidebar. On coarse pointers
    // the marker is hidden (zero rect), so fall back to the block rect.
    const markerAnchor = blockElement.querySelector<HTMLElement>('.annotation-marker');
    const anchorRect = markerAnchor && markerAnchor.getBoundingClientRect().width > 0
      ? markerAnchor.getBoundingClientRect()
      : blockElement.getBoundingClientRect();
    openAnnotations(annotations, anchorRect);
  };

  const cancelLongPress = () => {
    if (longPressTimer) {
      clearTimeout(longPressTimer);
      longPressTimer = undefined;
    }
    if (longPressElement) {
      longPressElement.removeAttribute('data-annotation-touch-hold');
      longPressElement = undefined;
    }
  };

  /** Resolves a touch target to its top-level rendered block. */
  const annotationBlockAt = (target: HTMLElement) => {
    if (!contentRef) return undefined;
    const blockElement = target.closest('.annotation-block') as HTMLElement | null;
    if (!blockElement || !contentRef.contains(blockElement)) return undefined;
    const block = renderedBlocks.get(blockElement.getAttribute('data-block-id') ?? '');
    return block ? { block, element: blockElement } : undefined;
  };

  /**
   * Touch equivalent of the hover marker: holding a rendered block opens its
   * annotation surface. Mouse pointers never start this timer.
   *
   * Real-device note: Android/iOS may begin native text selection before the
   * hold completes. That selection is deliberately treated as the text-range
   * affordance (its floating Annotate button), not as block intent, because
   * disabling text selection on touch would remove that entry point. While the
   * hold is pending, `data-annotation-touch-hold` suppresses the platform
   * callout menu (see global.css) so it cannot cover the composer; if native
   * selection wins the race, prose still annotates through the selection path.
   */
  const onContentPointerDown = (event: PointerEvent) => {
    // Any new press supersedes a touch long-press that never emitted its
    // synthetic click.
    suppressClickAfterLongPress = false;
    if (event.pointerType !== 'touch') return;
    cancelLongPress();
    if (
      !props.projectId ||
      !props.currentFilePath ||
      !annotationStore.visible()
    ) {
      return;
    }

    const target = event.target as HTMLElement | null;
    // Native controls keep their own touch behavior.
    if (!target || target.closest('a, button, input, textarea, select, .code-block-header')) {
      return;
    }
    const candidate = annotationBlockAt(target);
    if (!candidate) return;

    longPressStartX = event.clientX;
    longPressStartY = event.clientY;
    // Suppress the platform callout while the hold is live; text selection
    // itself stays enabled so the selection entry point keeps working.
    candidate.element.setAttribute('data-annotation-touch-hold', 'true');
    longPressElement = candidate.element;
    longPressTimer = setTimeout(() => {
      longPressTimer = undefined;
      // A text selection is the other annotation affordance; never turn its
      // gesture into a whole-block composer.
      const selection = document.getSelection();
      if (
        selection &&
        !selection.isCollapsed &&
        selection.rangeCount > 0 &&
        contentRef?.contains(selection.getRangeAt(0).startContainer)
      ) {
        return;
      }
      if (!annotationStore.canMutate()) return;

      suppressClickAfterLongPress = true;
      const rect = candidate.element.getBoundingClientRect();
      const annotations = blockAttachments.get(candidate.block.model.id) ?? [];
      // Same semantics as the marker: an annotated block shows its threads,
      // an empty block opens the composer.
      if (annotations.length > 0) openAnnotations(annotations, rect);
      else openComposer(blockAnchorFrom(candidate.block), candidate.block.model.text, rect);
    }, TOUCH_LONG_PRESS_MS);
  };

  const onContentPointerMove = (event: PointerEvent) => {
    if (event.pointerType !== 'touch' || !longPressTimer) return;
    if (
      Math.abs(event.clientX - longPressStartX) > TOUCH_LONG_PRESS_MOVE_TOLERANCE ||
      Math.abs(event.clientY - longPressStartY) > TOUCH_LONG_PRESS_MOVE_TOLERANCE
    ) {
      cancelLongPress();
    }
  };

  const onContentPointerEnd = (event: PointerEvent) => {
    if (event.pointerType === 'touch') cancelLongPress();
  };

  const onContentContextMenu = (event: Event) => {
    // Long-press on touch devices also raises the native text menu; the
    // composer already owns this gesture.
    if (suppressClickAfterLongPress) event.preventDefault();
  };

  const activateSelectionCapture = () => {
    const capture = selectionCapture();
    if (!capture) return;
    const target = annotationStore.reanchorTarget();
    if (target !== null) {
      void completeReanchor(target, capture.anchor);
      return;
    }
    openComposer(
      capture.anchor,
      capture.excerpt,
      new DOMRect(capture.left, capture.top, 0, 0)
    );
  };

  const updateSelectionCapture = () => {
    if (
      !contentRef ||
      !props.projectId ||
      !props.currentFilePath ||
      !annotationStore.visible() ||
      !annotationStore.canMutate()
    ) {
      setSelectionCapture(null);
      return;
    }

    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      setSelectionCapture(null);
      return;
    }

    const range = selection.getRangeAt(0);
    if (
      !contentRef.contains(range.startContainer) ||
      !contentRef.contains(range.endContainer)
    ) {
      setSelectionCapture(null);
      return;
    }

    const anchor = anchorFromSelection(contentRef, selection, renderedBlockList);
    if (!anchor) {
      setSelectionCapture(null);
      return;
    }

    const rect = range.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setSelectionCapture(null);
      return;
    }

    const excerpt = anchorExcerpt(anchor);
    // Touch UIs use the larger floating target sized in global.css.
    const coarsePointer = window.matchMedia('(pointer: coarse)').matches;
    const buttonWidth = coarsePointer ? 132 : 116;
    let left = rect.right + 8;
    if (left + buttonWidth > window.innerWidth - 8) {
      left = Math.max(8, rect.left - buttonWidth - 8);
    }
    const top = Math.max(8, rect.top - (coarsePointer ? 48 : 38));

    setSelectionCapture({ anchor, excerpt, left, top });
  };

  const applyOfflineState = () => {
    const offline = !annotationStore.canMutate();
    for (const marker of contentRef?.querySelectorAll<HTMLButtonElement>('.annotation-marker') ?? []) {
      // Annotated markers only open the read-only viewer, which stays
      // available offline. Only the creation path is disabled.
      const opensViewer = marker.classList.contains('has-annotation');
      marker.disabled = offline && !opensViewer;
      marker.title =
        marker.disabled
          ? 'Unavailable offline'
          : marker.dataset.defaultTitle || 'Annotate this block';
    }
  };

  const prepareAnnotationPass = () => {
    if (!contentRef) return;
    contentRef.classList.toggle('annotations-hidden', !annotationStore.visible());
    const blocks = assignBlockAnchors(contentRef);
    renderedBlocks = new Map(blocks.map((block) => [block.model.id, block]));
    renderedBlockList = blocks;
    ensureBlockMarkers(blocks);
    setSelectionCapture(null);
    applyDecorations();
  };

  /**
   * Keep the two highlight layers in one order: annotation marks are removed,
   * search scans the unwrapped text, then annotation segments are applied.
   * Search deliberately skips annotation marks, so applying annotations first
   * would hide their text from search.
   */
  const applyDecorations = () => {
    if (!contentRef) {
      annotationStore.setOutdatedSnapshots(new Map());
      props.onSearchResultsChange?.(0);
      return;
    }
    if (renderedBlockList.length === 0) {
      annotationStore.setOutdatedSnapshots(new Map());
      props.onSearchResultsChange?.(0);
      return;
    }
    contentRef.classList.toggle('annotations-hidden', !annotationStore.visible());

    const applied = applySearchAndAnnotationHighlights(
      contentRef,
      props.searchQuery || '',
      annotationStore.visible() ? annotationStore.annotations() : [],
      renderedBlockList
    );
    searchMatches = applied.searchMatches;
    blockAttachments = applied.attachments;
    // Status is computed over every annotation, not just the ones drawn:
    // hiding highlights must never make an Outdated annotation look Active
    // in the independently mounted column.
    annotationStore.setOutdatedSnapshots(
      resolveOutdated(
        renderedBlockList.map((block) => block.model),
        annotationStore.annotations()
      )
    );
    props.onSearchResultsChange?.(searchMatches.length);
    setActiveSearchMatch(
      searchMatches,
      untrack(() => props.currentSearchResult || 0)
    );
    applyOfflineState();
  };

  const onReanchorEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !isReanchoring()) return;
    annotationStore.cancelReanchor();
    setSelectionCapture(null);
    window.getSelection()?.removeAllRanges();
  };

  onMount(() => {
    contentRef?.addEventListener('click', onContentClick);
    contentRef?.addEventListener('pointerdown', onContentPointerDown);
    contentRef?.addEventListener('pointermove', onContentPointerMove);
    contentRef?.addEventListener('pointerup', onContentPointerEnd);
    contentRef?.addEventListener('pointercancel', onContentPointerEnd);
    contentRef?.addEventListener('contextmenu', onContentContextMenu);
    contentRef?.addEventListener('touchend', updateSelectionCapture);
    document.addEventListener('selectionchange', updateSelectionCapture);
    contentRef?.addEventListener('mouseup', updateSelectionCapture);
    document.addEventListener('keyup', updateSelectionCapture);
    document.addEventListener('keydown', onReanchorEscape);
  });

  createEffect(() => {
    const projectId = props.projectId;
    const relativePath = props.currentFilePath;
    if (projectId && relativePath) {
      void annotationStore.load(projectId, relativePath);
    } else {
      annotationStore.reset();
    }
  });

  createEffect(() => {
    renderedHtml();
    annotationStore.annotations();
    // Re-applying on visibility keeps highlights and markers in sync when the
    // reading-mode toggle flips without a re-render.
    annotationStore.visible();
    props.searchQuery;
    applyDecorations();
  });

  // Offline Mode disables creation/editing controls in place, including
  // markers that were rendered before the connection dropped.
  createEffect(() => {
    annotationStore.canMutate();
    applyOfflineState();
  });

  // The annotation column asks the rendered document to reveal an anchor.
  // Depend only on jumpRequest: replies/edits/resolves mutate annotations and
  // must not replay the last jump.
  let handledJumpNonce = 0;
  createEffect(() => {
    const jump = annotationStore.jumpRequest();
    if (!jump || jump.nonce === handledJumpNonce) return;
    handledJumpNonce = jump.nonce;

    const annotation = untrack(() => annotationStore.annotations()).find(
      (candidate) => candidate.id === jump.annotationId,
    );
    // Text-range anchors may span several segments; any segment with a block
    // identity gives us a landing point. Prefer the annotation's first mark so
    // the exact selected text is focused.
    const segment = annotation?.anchor?.segments?.find(
      (part) => part.kind === 'block' || part.kind === 'text',
    );
    if (!annotation || !segment) {
      annotationStore.clearJump();
      return;
    }

    const timer = setTimeout(() => {
      const mark = contentRef?.querySelector<HTMLElement>(
        `mark[data-annotation-id="${annotation.id}"]`,
      );
      // Recompute the block identity instead of trusting the stored hash:
      // after an identical block is inserted above, the old hash now names the
      // new block and a stored-hash query would silently miss.
      const resolution = resolveAnchor(
        renderedBlockList.map((rendered) => rendered.model),
        annotation.anchor,
      );
      const resolvedBlockId =
        resolution.status === 'resolved' ? resolution.segments[0]?.blockId : undefined;
      const block = resolvedBlockId ? renderedBlocks.get(resolvedBlockId)?.element : undefined;
      const target = mark ?? block;
      if (!target) {
        annotationStore.clearJump();
        return;
      }

      const scrollTarget = block ?? (target.closest('.annotation-block') as HTMLElement | null);
      target.classList.add('annotation-jump-target');
      revealTarget(target, scrollTarget ?? target);
      setTimeout(() => target.classList.remove('annotation-jump-target'), 1600);

      // Consume the request so a remount cannot replay it.
      annotationStore.clearJump();
    }, 0);

    onCleanup(() => clearTimeout(timer));
  });

  // The annotation column can ask the viewer to open a thread that has no
  // highlight to click (Outdated annotations).
  let handledViewNonce = 0;
  createEffect(() => {
    const request = annotationStore.viewRequest();
    if (!request || request.nonce === handledViewNonce) return;
    handledViewNonce = request.nonce;

    const annotation = untrack(() => annotationStore.annotations()).find(
      (candidate) => candidate.id === request.annotationId,
    );
    annotationStore.clearView();
    if (!annotation) return;
    openViewer(annotation, new DOMRect(request.left, request.top, 0, 0));
  });

  createEffect(() => {
    if (!panel()) return;
    const onDocumentPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && panelRef?.contains(target)) return;
      setPanel(null);
    };
    const onDocumentKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setPanel(null);
    };
    document.addEventListener('mousedown', onDocumentPointerDown);
    document.addEventListener('keydown', onDocumentKeyDown);
    onCleanup(() => {
      document.removeEventListener('mousedown', onDocumentPointerDown);
      document.removeEventListener('keydown', onDocumentKeyDown);
    });
  });


  const parsed = createMemo(() => parseFrontmatter(props.content));
  const frontmatterData = () => parsed().data;
  const markdownBody = () => parsed().content;

  const addCodeBlockHeaders = (container: HTMLElement) => {
    const preElements = container.querySelectorAll('pre');
    
    preElements.forEach((pre) => {
      // Prevent duplicate headers
      if (pre.querySelector('.code-block-header')) return;
      
      // Get language from data-lang attribute
      const lang = pre.getAttribute('data-lang') || 'text';
      
      // Create header container
      const header = document.createElement('div');
      header.className = `code-block-header`;
      
      // Create language tag
      const langTag = document.createElement('span');
      langTag.className = 'code-lang-tag';
      langTag.textContent = lang;
      
      // Create copy button
      const copyBtn = document.createElement('button');
      copyBtn.className = 'copy-button';
      copyBtn.textContent = 'Copy';
      
      copyBtn.onclick = async () => {
        const code = pre.querySelector('code')?.textContent || '';
        try {
          if (navigator.clipboard) {
            await navigator.clipboard.writeText(code);
          } else {
            // Fallback for older browsers
            const textarea = document.createElement('textarea');
            textarea.value = code;
            document.body.appendChild(textarea);
            textarea.select();
            document.execCommand('copy');
            document.body.removeChild(textarea);
          }
          copyBtn.textContent = 'Copied';
          copyBtn.classList.add('copied');
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
            copyBtn.classList.remove('copied');
          }, 2000);
        } catch (error) {
          console.error('Failed to copy code:', error);
          copyBtn.textContent = 'Copy failed';
          copyBtn.classList.add('failed');
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
            copyBtn.classList.remove('failed');
          }, 2000);
        }
      };
      
      header.appendChild(langTag);
      header.appendChild(copyBtn);
      pre.appendChild(header);
    });
  };

  const setupCodeBlocks = () => {
    if (!containerRef) return;

    // First add headers to all code blocks
    addCodeBlockHeaders(containerRef);

    const preElements = containerRef.querySelectorAll('pre[data-lang]');
    
    preElements.forEach((pre) => {
      const lang = pre.getAttribute('data-lang') || 'text';
      
      if (!isDiagramLanguage(lang)) return;

      const wrapper = document.createElement('div');
      wrapper.className = 'code-block-wrapper';
      pre.parentNode?.insertBefore(wrapper, pre);

      const encodedCode = btoa(unescape(encodeURIComponent(pre.querySelector('code')?.textContent || '')));
      wrapper.setAttribute('data-diagram-code', encodedCode);
      wrapper.setAttribute('data-diagram-type', lang);

      // Move header out of pre and into wrapper
      const header = pre.querySelector('.code-block-header');
      if (!header) {
        wrapper.appendChild(pre);
        return;
      }
      header.remove();
      wrapper.appendChild(header);
      wrapper.appendChild(pre);

      const toggleBtn = document.createElement('button');
      toggleBtn.className = 'diagram-toggle-btn';
      toggleBtn.type = 'button';
      toggleBtn.setAttribute('aria-label', 'Toggle rendered diagram');
      toggleBtn.title = 'View rendered diagram';
      toggleBtn.innerHTML = `
        <svg class="icon-source" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <polyline points="16 18 22 12 16 6"/>
          <polyline points="8 6 2 12 8 18"/>
        </svg>
        <svg class="icon-render" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="display:none">
          <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
          <circle cx="8.5" cy="8.5" r="1.5"/>
          <polyline points="21 15 16 10 5 21"/>
        </svg>
      `;

      const zoomBtn = document.createElement('button');
      zoomBtn.className = 'diagram-zoom-btn';
      zoomBtn.type = 'button';
      zoomBtn.setAttribute('aria-label', 'Zoom in');
      zoomBtn.title = 'Zoom in';
      zoomBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="8"/>
          <line x1="21" y1="21" x2="16.65" y2="16.65"/>
          <line x1="11" y1="8" x2="11" y2="14"/>
          <line x1="8" y1="11" x2="14" y2="11"/>
        </svg>
      `;

      header.insertBefore(zoomBtn, header.firstChild);
      header.insertBefore(toggleBtn, header.firstChild);

      let isSourceMode = false;
      let renderedSvg = '';

      const renderDiagramContent = async () => {
        try {
          const diagramCode = decodeDiagramCode(wrapper.getAttribute('data-diagram-code') || '');
          const svg = await renderDiagram(lang as DiagramType, diagramCode, props.theme || 'light');
          renderedSvg = svg;
          const diagramDiv = document.createElement('div');
          diagramDiv.className = 'diagram-rendered';
          diagramDiv.innerHTML = svg;
          if (pre.parentNode === wrapper) {
            wrapper.replaceChild(diagramDiv, pre);
          }
          wrapper.classList.add('diagram-mode');
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'Failed to render';
          const errorDiv = document.createElement('div');
          errorDiv.className = 'diagram-error';
          errorDiv.textContent = errorMessage;
          if (pre.parentNode === wrapper) {
            wrapper.replaceChild(errorDiv, pre);
          }
        }
      };

      // Set initial icon state for render mode (show source icon to indicate "click to view source")
      const iconSource = toggleBtn.querySelector('.icon-source') as SVGElement;
      const iconRender = toggleBtn.querySelector('.icon-render') as SVGElement;
      iconSource.style.display = '';
      iconRender.style.display = 'none';
      toggleBtn.title = 'View source';
      zoomBtn.style.display = '';

      // Auto-render diagram on load
      renderDiagramContent();

      toggleBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        isSourceMode = !isSourceMode;
        const iconSource = toggleBtn.querySelector('.icon-source') as SVGElement;
        const iconRender = toggleBtn.querySelector('.icon-render') as SVGElement;

        if (isSourceMode) {
          iconSource.style.display = 'none';
          iconRender.style.display = '';
          toggleBtn.title = 'View rendered diagram';
          zoomBtn.style.display = 'none';
          wrapper.classList.remove('diagram-mode');
          // Remove diagram div if present
          const diagramDiv = wrapper.querySelector('.diagram-rendered');
          if (diagramDiv) {
            diagramDiv.remove();
          }
          // Add pre back if not present
          if (!wrapper.contains(pre)) {
            wrapper.appendChild(pre);
          }
        } else {
          iconSource.style.display = '';
          iconRender.style.display = 'none';
          toggleBtn.title = 'View source';
          zoomBtn.style.display = '';
          if (!renderedSvg) {
            await renderDiagramContent();
          } else {
            // Remove pre if present
            if (wrapper.contains(pre)) {
              pre.remove();
            }
            const diagramDiv = document.createElement('div');
            diagramDiv.className = 'diagram-rendered';
            diagramDiv.innerHTML = renderedSvg;
            wrapper.appendChild(diagramDiv);
            wrapper.classList.add('diagram-mode');
          }
        }
      });

      zoomBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const diagramCode = decodeDiagramCode(wrapper.getAttribute('data-diagram-code') || '');
        setZoomSource({ type: lang as DiagramType, code: diagramCode, theme: props.theme || 'light' });
        setZoomModalOpen(true);
      });
    });
  };

  const extractHeadingsFromHtml = (): Heading[] => {
    if (!containerRef) return [];

    const headingElements = containerRef.querySelectorAll('h1, h2, h3, h4, h5, h6');
    const headings: Heading[] = [];

    headingElements.forEach((el) => {
      const level = parseInt(el.tagName.charAt(1));
      const text = el.textContent || '';
      const id = el.id || generateHeadingId(text);

      if (!el.id) {
        el.id = id;
      }

      headings.push({
        depth: level,
        text: text.trim(),
        id,
      });
    });

    return headings;
  };


  const openDiagramZoom = (placeholder: HTMLElement) => {
    const type = placeholder.getAttribute('data-type') as DiagramType;
    const encodedCode = placeholder.getAttribute('data-code') || '';
    const theme = (placeholder.getAttribute('data-theme') as 'light' | 'dark') || 'light';
    try {
      const code = decodeDiagramCode(encodedCode);
      setZoomSource({ type, code, theme });
      setZoomModalOpen(true);
    } catch (err) {
      console.error('Failed to decode diagram code for zoom:', err);
    }
  };

  const setupInternalLinkHandlers = (container: HTMLElement) => {
    const internalLinks = container.querySelectorAll('a.internal-link[data-relative-path]');
    internalLinks.forEach((link) => {
      link.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const targetPath = (e.currentTarget as HTMLElement).getAttribute('data-relative-path');
        if (targetPath && props.onFileOpen) {
          props.onFileOpen(targetPath);
        }
      });
    });
  };

  /**
   * Wrap every Markdown body table in the shared table wrapper and add the
   * Expand table action row. The wrapper is the Annotation block; its content
   * text comes only from the table, so this injected chrome never affects
   * search or Anchor ranges. Idempotent for repeated preparation passes.
   */
  const setupTableExpandActions = (container: HTMLElement) => {
    const tables = Array.from(container.querySelectorAll('table'));
    for (const table of tables) {
      if (table.closest('.table-wrapper')) continue;
      if (table.closest('.code-block-wrapper')) continue;

      const wrapper = document.createElement('div');
      wrapper.className = 'table-wrapper';
      table.parentNode?.insertBefore(wrapper, table);

      // The action row sits outside the horizontal scroll container so it
      // stays put while a wide table scrolls underneath.
      const scroll = document.createElement('div');
      scroll.className = 'table-scroll';
      scroll.appendChild(table);

      const actionRow = document.createElement('div');
      actionRow.className = 'table-action-row';

      const expandButton = document.createElement('button');
      expandButton.type = 'button';
      expandButton.className = 'table-expand-btn';
      expandButton.setAttribute('aria-label', 'Expand table');
      expandButton.title = 'Expand table';
      expandButton.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>';

      expandButton.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        openExpandedTable(table, expandButton);
      });

      actionRow.appendChild(expandButton);
      wrapper.appendChild(actionRow);
      wrapper.appendChild(scroll);
    }
  };

  const renderMarkdown = async () => {
    const content = markdownBody();
    if (!content) {
      setRenderedHtml('');
      return;
    }

    setIsRendering(true);

    try {
      await getHighlighter();

      const marked = createMarkdownPipeline({
        currentFilePath: props.currentFilePath,
        projectId: props.projectId,
      });

      let html = await marked.parse(content) as string;

      html = sanitizeMarkdownHtml(html);

      const codeBlockRegex = /<pre class="shiki-code-block" data-lang="([^"]*)"><code class="language-[^"]*">([\s\S]*?)<\/code><\/pre>/g;
      const codeBlocks: { lang: string; code: string }[] = [];

      let matchResult;
      while ((matchResult = codeBlockRegex.exec(html)) !== null) {
        codeBlocks.push({
          lang: matchResult[1],
          code: unescapeHtml(matchResult[2]),
        });
      }

      const highlightPromises = codeBlocks.map(async (block) => {
        try {
          const result = await highlightCode({
            code: block.code,
            lang: block.lang,
            theme: props.theme,
          });
          return result.html;
        } catch {
          return `<pre><code class="language-${block.lang}">${escapeHtml(block.code)}</code></pre>`;
        }
      });

      const highlightedBlocks = await Promise.all(highlightPromises);

      let index = 0;
      html = html.replace(/<pre class="shiki-code-block" data-lang="([^"]*)"><code[^>]*>[\s\S]*?<\/code><\/pre>/g, (_match, lang) => {
        const highlighted = highlightedBlocks[index++] || '';
        return highlighted.replace(/<pre([^>]*)>/, `<pre$1 data-lang="${lang}">`);
      });

      setRenderedHtml(html);

      if (renderTimer) clearTimeout(renderTimer);
      renderTimer = setTimeout(() => {
        if (containerRef) {
          // Setup code blocks (headers + diagram toggle)
          setupCodeBlocks();

          // Setup internal link click handlers
          setupInternalLinkHandlers(containerRef);

          // Normalize body tables and add the Expand table action. The
          // Frontmatter panel is a sibling surface, not Markdown body content.
          if (contentRef) {
            setupTableExpandActions(contentRef);
            setupMarkdownImages(contentRef, openImage);
          }

          // Assign stable block identities and annotation markers.
          prepareAnnotationPass();

          // Extract headings (existing logic)
          if (props.onHeadingsExtracted) {
            const headings = extractHeadingsFromHtml();
            props.onHeadingsExtracted?.(headings);
          }
        }
      }, 0);
    } catch (error) {
      console.error('Failed to render markdown:', error);
      setRenderedHtml(`<div class="error">Failed to render markdown</div>`);
    } finally {
      setIsRendering(false);
    }
  };

  createEffect(() => {
    props.content;
    props.theme;
    renderMarkdown();
  });

  createEffect(() => {
    props.currentSearchResult;
    setActiveSearchMatch(searchMatches, props.currentSearchResult || 0);
  });

  onCleanup(() => {
    if (renderTimer) {
      clearTimeout(renderTimer);
    }
    // A pending hold must not call openComposer/openAnnotations after unmount.
    cancelLongPress();
    suppressClickAfterLongPress = false;
    contentRef?.removeEventListener('click', onContentClick);
    contentRef?.removeEventListener('pointerdown', onContentPointerDown);
    contentRef?.removeEventListener('pointermove', onContentPointerMove);
    contentRef?.removeEventListener('pointerup', onContentPointerEnd);
    contentRef?.removeEventListener('pointercancel', onContentPointerEnd);
    contentRef?.removeEventListener('contextmenu', onContentContextMenu);
    contentRef?.removeEventListener('touchend', updateSelectionCapture);
    contentRef?.removeEventListener('mouseup', updateSelectionCapture);
    document.removeEventListener('selectionchange', updateSelectionCapture);
    document.removeEventListener('keyup', updateSelectionCapture);
    document.removeEventListener('keydown', onReanchorEscape);
  });

  const renderComposer = (current: AnnotationPanel) => {
    if (current.mode !== 'composer') return null;
    const offline = !annotationStore.canMutate();
    return (
      <div class="annotation-composer">
        <label class="annotation-composer-label" for="annotation-note-body">Note</label>
        <p class="annotation-anchor-excerpt">{current.excerpt.slice(0, 160)}</p>
        <textarea
          id="annotation-note-body"
          class="annotation-composer-input"
          rows={4}
          placeholder="Write a note… Markdown is supported"
          value={composerBody()}
          disabled={offline}
          onInput={(event) => setComposerBody(event.currentTarget.value)}
          ref={(element) => setTimeout(() => element.focus(), 0)}
        />
        <Show when={offline}>
          <p class="annotation-offline-note">Read-only while offline</p>
        </Show>
        <Show when={annotationError()}>
          <p class="annotation-error" role="alert">{annotationError()}</p>
        </Show>
        <div class="annotation-popover-actions">
          <button type="button" class="annotation-action-secondary" onClick={() => setPanel(null)}>
            Cancel
          </button>
          <button
            type="button"
            class="annotation-action-primary"
            disabled={offline || savingAnnotation() || composerBody().trim().length === 0}
            onClick={() => void saveAnnotation()}
          >
            {savingAnnotation() ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    );
  };

  const viewerAnnotation = (): Annotation | undefined => {
    const current = panel();
    if (!current || current.mode !== 'view') return undefined;
    return (
      annotationStore.annotations().find((candidate) => candidate.id === current.annotation.id) ??
      current.annotation
    );
  };

  const renderViewer = (current: AnnotationPanel) => {
    if (current.mode !== 'view') return null;
    const annotation = viewerAnnotation() ?? current.annotation;
    const offline = !annotationStore.canMutate();
    const outdated = () => annotationStore.isOutdated(annotation.id);
    const snapshot = () =>
      annotationStore.outdatedSnapshot(annotation.id) ?? annotation.snapshot ?? '';

    return (
      <div class="annotation-viewer">
        <p class="annotation-anchor-excerpt">{anchorExcerpt(annotation.anchor).slice(0, 120)}</p>
        <Show when={outdated()}>
          <div class="annotation-outdated" role="status">
            <span class="annotation-outdated-badge">Outdated</span>
            <p class="annotation-outdated-snapshot">
              <span class="annotation-outdated-label">Originally anchored text</span>
              <span class="annotation-outdated-text">{snapshot()}</span>
            </p>
            <button
              type="button"
              class="annotation-action-secondary"
              disabled={offline}
              title={offline ? 'Unavailable offline' : undefined}
              onClick={() => {
                annotationStore.startReanchor(annotation.id);
                setPanel(null);
              }}
            >
              Re-anchor
            </button>
          </div>
        </Show>
        <AnnotationThread annotation={annotation} onDelete={() => setPanel(null)} />
      </div>
    );
  };

  const renderChooser = (current: AnnotationPanel) => {
    if (current.mode !== 'chooser') return null;
    return (
      <div class="annotation-chooser">
        <p class="annotation-composer-label">Annotations here</p>
        <div class="annotation-chooser-list">
          <For each={current.annotations}>
            {(annotation) => (
              <button
                type="button"
                class="annotation-chooser-item"
                onClick={() =>
                  setPanel({
                    mode: 'view',
                    annotation,
                    left: current.left,
                    top: current.top,
                  })
                }
              >
                <span class="annotation-chooser-excerpt">{anchorExcerpt(annotation.anchor).slice(0, 120)}</span>
                <span class="annotation-chooser-note">
                  {annotation.notes[0]?.body ?? ''}
                </span>
              </button>
            )}
          </For>
        </div>
      </div>
    );
  };

  return (
    <div
      ref={containerRef}
      class={`markdown-view ${props.class || ''} ${isRendering() ? 'rendering' : ''} ${props.theme === 'dark' ? 'dark' : ''}`}
      data-theme={props.theme}
    >
      <Show when={isRendering()}>
        <div class="markdown-loading-overlay">
          <div class="markdown-loading-spinner"></div>
        </div>
      </Show>
      {hasFrontmatter(frontmatterData()) && (
        <FrontmatterPanel data={frontmatterData()} />
      )}
      <div ref={contentRef} class="markdown-content" innerHTML={renderedHtml()} />
      <Show when={selectionCapture()}>
        {(capture) => (
          <Portal>
            <button
              type="button"
              class="annotation-selection-button"
              aria-label={
                isReanchoring() ? 'Re-anchor annotation to selected text' : 'Annotate selected text'
              }
              style={{
                left: `${capture().left}px`,
                top: `${capture().top}px`,
              }}
              onMouseDown={(event) => event.preventDefault()}
              on:touchstart={(event) => {
                // Direct (non-delegated) listener: preventDefault must run
                // before the browser collapses the live selection.
                event.preventDefault();
                activateSelectionCapture();
              }}
              onClick={activateSelectionCapture}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>
              {isReanchoring() ? 'Re-anchor' : 'Annotate'}
            </button>
          </Portal>
        )}
      </Show>
      <Show when={panel()}>
        {(current) => (
          <Portal>
            <div
              ref={panelRef}
              class="annotation-popover"
              role="dialog"
              aria-label={
                current().mode === 'composer'
                  ? 'New annotation'
                  : current().mode === 'chooser'
                    ? 'Annotations here'
                    : 'Annotation'
              }
              style={{ left: `${current().left}px`, top: `${current().top}px` }}
            >
              {renderComposer(current())}
              {renderViewer(current())}
              {renderChooser(current())}
            </div>
          </Portal>
        )}
      </Show>
      <Show when={expandedTable()}>
        {(table) => (
          <ExpandedTableDialog
            table={table()}
            theme={props.theme}
            onClose={closeExpandedTableRestoringFocus}
            onFileOpen={openFileFromExpandedTable}
            onAnchorNavigate={navigateFromExpandedTable}
            onImageOpen={openImage}
          />
        )}
      </Show>
      <Show when={previewImage()} keyed>
        {(preview) => <MarkdownImageDialog {...preview} onClose={() => setPreviewImage(undefined)} />}
      </Show>
      <DiagramZoomModal
        isOpen={zoomModalOpen()}
        onClose={() => setZoomModalOpen(false)}
        source={zoomSource()}
        title="Diagram preview"
      />
    </div>
  );
};

export default MarkdownView;
