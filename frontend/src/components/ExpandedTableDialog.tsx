import { Component } from 'solid-js';
import { Dialog, DialogClose, DialogContent } from './ui';
import './ExpandedTableDialog.css';

export interface ExpandedTableDialogProps {
  /** A detached, already-sanitized copy of the originating table. */
  table: HTMLTableElement;
  onClose: () => void;
  /** Resolved project-relative path from an internal file link. */
  onFileOpen?: (path: string) => void;
  /** Fragment without the leading `#` from an in-document link. */
  onAnchorNavigate?: (hash: string) => void;
}

/**
 * Read-only Expanded Table presentation. The shared Dialog primitive owns
 * modal semantics, focus containment, Escape and backdrop dismissal, and the
 * shared open motion.
 */
const ExpandedTableDialog: Component<ExpandedTableDialogProps> = (props) => {
  /**
   * The dialog's copy has no direct link listeners. Classify only the two
   * in-app navigation kinds here; external, mail, and telephone links keep
   * their native new-tab behavior and the dialog stays available.
   */
  const handleContentClick = (event: MouseEvent) => {
    const target = event.target;
    const anchor = target instanceof Element ? target.closest('a[href]') : null;
    if (!(anchor instanceof HTMLAnchorElement)) return;

    // Relative file links carry href="#" as well, so test them first.
    const relativePath = anchor.getAttribute('data-relative-path');
    if (relativePath) {
      event.preventDefault();
      event.stopPropagation();
      props.onFileOpen?.(relativePath);
      return;
    }

    const href = anchor.getAttribute('href') ?? '';
    if (href.startsWith('#')) {
      event.preventDefault();
      event.stopPropagation();
      props.onAnchorNavigate?.(href.slice(1));
    }
  };

  return (
    <Dialog
      open={true}
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        class="expanded-table-dialog"
        aria-label="Expanded table"
        onClose={props.onClose}
      >
        <div class="expanded-table-header">
          <h2 class="expanded-table-title">Expanded table</h2>
        </div>
        <DialogClose onClick={props.onClose} />
        <div
          class="expanded-table-content"
          style={{ '--md-table-white-space': 'normal' }}
          onClick={handleContentClick}
        >
          <div
            class="expanded-table-table"
            ref={(element) => element.replaceChildren(props.table)}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
};

export default ExpandedTableDialog;
