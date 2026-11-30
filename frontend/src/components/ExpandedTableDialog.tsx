import { Component } from 'solid-js';
import { Dialog, DialogClose, DialogContent } from './ui';
import './ExpandedTableDialog.css';

export interface ExpandedTableDialogProps {
  /** A detached, already-sanitized copy of the originating table. */
  table: HTMLTableElement;
  onClose: () => void;
}

/**
 * Read-only Expanded Table presentation. The shared Dialog primitive owns
 * modal semantics, focus containment, Escape and backdrop dismissal, and the
 * shared open motion.
 */
const ExpandedTableDialog: Component<ExpandedTableDialogProps> = (props) => {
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
