import { onCleanup, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import ImagePreview from './ImagePreview';
import './MarkdownImageDialog.css';

export function setupMarkdownImages(
  root: HTMLElement,
  open: (image: HTMLImageElement, trigger: HTMLElement) => void,
) {
  for (const image of root.querySelectorAll<HTMLImageElement>('img[src], img[srcset]')) {
    if (image.closest('button')) continue;

    const label = image.alt ? `Enlarge image: ${image.alt}` : 'Enlarge image';
    const link = image.closest('a[href]');
    if (link) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'markdown-image-action';
      button.setAttribute('aria-label', label);
      button.textContent = 'Enlarge';
      link.insertAdjacentElement('afterend', button);
      button.addEventListener('click', () => open(image, button));
      continue;
    }

    image.classList.add('markdown-image-trigger');
    image.setAttribute('role', 'button');
    image.setAttribute('aria-label', label);
    image.tabIndex = 0;
    image.addEventListener('click', () => open(image, image));
    image.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      if (!event.repeat) open(image, image);
    });
  }
}

export default function MarkdownImageDialog(props: {
  image: HTMLImageElement;
  trigger: HTMLElement;
  onClose: () => void;
}) {
  let dialog!: HTMLDialogElement;

  onMount(() => dialog.showModal());
  onCleanup(() => {
    dialog.close();
    if (props.trigger.isConnected) props.trigger.focus({ preventScroll: true });
  });

  return (
    <Portal>
      <dialog
        ref={dialog}
        class="markdown-image-dialog"
        aria-label="Image preview"
        onClose={props.onClose}
        onClick={(event) => {
          if (event.target === dialog) dialog.close();
        }}
      >
        <div class="markdown-image-panel">
          <button type="button" class="markdown-image-close" onClick={() => dialog.close()}>
            Close
          </button>
          <ImagePreview
            src={props.image.currentSrc || props.image.src}
            fileName={props.image.alt || 'Image'}
            embedded
          />
        </div>
      </dialog>
    </Portal>
  );
}
