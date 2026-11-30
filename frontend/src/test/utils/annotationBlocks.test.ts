import { describe, expect, it } from 'vitest';
import {
  assignBlockAnchors,
  ensureBlockMarkers,
  blockAnchorFrom,
  applyAnnotationHighlights,
  applySearchAndAnnotationHighlights,
  resolveOutdated,
} from '../../utils/annotationBlocks';
import { encodeDiagramCode } from '../../utils/markdown';
import type { Annotation } from '../../types';

function createRoot(html: string): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = html;
  return root;
}

function tableBlocks(html: string) {
  return assignBlockAnchors(createRoot(html)).filter(
    (block) => block.model.type === 'table'
  );
}

describe('annotationBlocks', () => {
  it('assigns deterministic block ids to identical content', () => {
    const html = '<h1>Title</h1><p>Hello world</p>';
    const first = assignBlockAnchors(createRoot(html));
    const second = assignBlockAnchors(createRoot(html));

    expect(first.map((block) => block.model.id)).toEqual(
      second.map((block) => block.model.id)
    );
    expect(first[1].model.text).toBe('Hello world');
  });

  it('distinguishes identical blocks by occurrence', () => {
    const blocks = assignBlockAnchors(createRoot('<p>Same</p><p>Same</p>'));

    expect(blocks).toHaveLength(2);
    expect(blocks[0].model.id).not.toBe(blocks[1].model.id);
  });

  it('records the heading path in effect for each block', () => {
    const blocks = assignBlockAnchors(
      createRoot(
        '<h1>Intro</h1><p>alpha</p><h2>Details</h2><p>beta</p><h2>Other</h2><p>gamma</p>'
      )
    );

    expect(blocks.find((block) => block.model.text === 'alpha')?.model.headingPath).toEqual(['Intro']);
    expect(blocks.find((block) => block.model.text === 'beta')?.model.headingPath).toEqual([
      'Intro',
      'Details',
    ]);
    expect(blocks.find((block) => block.model.text === 'gamma')?.model.headingPath).toEqual([
      'Intro',
      'Other',
    ]);
  });

  it('anchors code blocks to their source, not header chrome', () => {
    const root = createRoot(
      '<pre data-lang="rust"><code>const value = 1;</code></pre>'
    );
    const pre = root.firstElementChild as HTMLElement;
    const header = document.createElement('div');
    header.className = 'code-block-header';
    header.textContent = 'rustCopy';
    pre.appendChild(header);

    const [block] = assignBlockAnchors(root);

    expect(block.model.type).toBe('code');
    expect(block.model.text).toBe('const value = 1;');
  });

  it('anchors diagram wrappers to the diagram source', () => {
    const source = 'graph TD; A-->B;';
    const root = createRoot(
      `<div class="code-block-wrapper" data-diagram-code="${encodeDiagramCode(source)}">` +
        '<div class="code-block-header">mermaidCopy</div>' +
        `<pre><code>${source}</code></pre></div>`
    );

    const [block] = assignBlockAnchors(root);

    expect(block.model.type).toBe('code');
    expect(block.model.text).toBe(source);
  });

  it('anchors table wrappers to the table content', () => {
    const blocks = assignBlockAnchors(
      createRoot(
        '<div class="table-wrapper"><table><thead><tr><th>Name</th></tr></thead></table></div>'
      )
    );

    expect(blocks[0].model.type).toBe('table');
    expect(blocks[0].model.text).toBe('Name');
  });

  it('keeps raw HTML table identity stable when normalized into the wrapper', () => {
    const table =
      '<table><thead><tr><th>Name</th></tr></thead>' +
      '<tbody><tr><td>Alpha</td></tr></tbody></table>';
    const attributed =
      '<table class="data" align="left"><thead><tr><th>Name</th></tr></thead>' +
      '<tbody><tr><td>Alpha</td></tr></tbody></table>';

    const [bare] = tableBlocks(`<h1>Raw</h1>${table}`);
    const [attributedBlock] = tableBlocks(`<h1>Raw</h1>${attributed}`);
    const [wrapped] = tableBlocks(
      `<h1>Raw</h1><div class="table-wrapper">${table}</div>`
    );

    // Normalization changes the DOM edge, never the Annotation identity.
    expect(bare.model).toEqual(wrapped.model);
    expect(attributedBlock.model).toEqual(wrapped.model);
    expect(wrapped.model.type).toBe('table');
    expect(wrapped.model.text).toBe('NameAlpha');
    expect(wrapped.model.headingPath).toEqual(['Raw']);
  });

  it('preserves occurrence ordering for repeated raw HTML tables', () => {
    const table =
      '<table><thead><tr><th>Name</th></tr></thead>' +
      '<tbody><tr><td>Alpha</td></tr></tbody></table>';

    const [rawFirst, rawSecond] = tableBlocks(`<h1>Raw</h1>${table}${table}`);
    const [wrappedFirst, wrappedSecond] = tableBlocks(
      `<h1>Raw</h1><div class="table-wrapper">${table}</div>` +
        `<div class="table-wrapper">${table}</div>`
    );

    expect(rawFirst.model.id).toBe(wrappedFirst.model.id);
    expect(rawSecond.model.id).toBe(wrappedSecond.model.id);
    expect(rawFirst.model.id).not.toBe(rawSecond.model.id);
  });

  it('highlights a quote that spans table cells inside those cells', () => {
    // Rendered shape as the Markdown pipeline emits it: newlines between the
    // cells are text children of the row, not of any cell.
    const root = createRoot(
      '<div class="table-wrapper"><table>\n<thead>\n<tr>\n<th>Key</th>\n<th>Value</th>\n</tr>\n</thead>\n' +
        '<tbody><tr>\n<td>alpha</td>\n<td>beta</td>\n</tr>\n<tr>\n<td>gamma</td>\n<td>delta</td>\n</tr>\n</tbody></table></div>'
    );
    const blocks = assignBlockAnchors(root);
    const blockModel = blocks[0].model;
    expect(blockModel.text).toBe('Key Value alpha beta gamma delta');
    const crossCell = annotationFor(31, {
      version: 1,
      segments: [
        {
          kind: 'text',
          blockHash: blockModel.id,
          blockText: blockModel.text,
          blockType: 'table',
          headingPath: [],
          quote: 'alpha beta',
          prefix: 'Key Value ',
          suffix: ' gamma delta',
        },
      ],
    });
    const crossRow = annotationFor(32, {
      version: 1,
      segments: [
        {
          kind: 'text',
          blockHash: blockModel.id,
          blockText: blockModel.text,
          blockType: 'table',
          headingPath: [],
          quote: 'beta gamma',
          prefix: 'Key Value alpha ',
          suffix: ' delta',
        },
      ],
    });

    const applied = applyAnnotationHighlights(root, [crossCell, crossRow], blocks);

    expect(applied.attachments.get(blockModel.id)?.map((annotation) => annotation.id)).toEqual([31, 32]);
    const texts = (id: number) =>
      Array.from(root.querySelectorAll(`mark[data-annotation-id="${id}"]`)).map(
        (mark) => mark.textContent
      );
    expect(texts(31)).toEqual(['alpha', 'beta']);
    expect(texts(32)).toEqual(['beta', 'gamma']);

    // A <mark> under a table, row group, or row is wrapped by the browser in
    // an anonymous cell, which re-flows the whole table.
    expect(root.querySelectorAll('table > mark, thead > mark, tbody > mark, tr > mark')).toHaveLength(0);
    // Overlapping ranges nest (annotation 32 shares "beta" with 31); either
    // way every mark stays inside a cell.
    expect(
      Array.from(root.querySelectorAll('mark[data-annotation-highlight]')).map(
        (mark) => Boolean(mark.closest('td, th'))
      )
    ).toEqual([true, true, true, true]);
  });

  it('builds a versioned whole-block anchor payload', () => {
    const [block] = assignBlockAnchors(
      createRoot('<h1>Intro</h1><p>alpha</p>')
    ).filter((candidate) => candidate.model.text === 'alpha');

    const anchor = blockAnchorFrom(block);

    expect(anchor.version).toBe(1);
    expect(anchor.segments).toEqual([
      {
        kind: 'block',
        blockHash: block.model.id,
        blockText: 'alpha',
        blockType: 'p',
        headingPath: ['Intro'],
      },
    ]);
  });

  it('adds markers with a content-based accessible label', () => {
    const blocks = assignBlockAnchors(createRoot('<p>alpha</p>'));
    ensureBlockMarkers(blocks);

    const marker = blocks[0].element.querySelector('button');
    expect(marker?.getAttribute('aria-label')).toBe('Annotate this block: alpha');
  });

  it('attaches multiple annotations to the same block', () => {
    const root = createRoot('<p>alpha</p><p>beta</p>');
    const blocks = assignBlockAnchors(root);
    const first = annotationFor(7, blockAnchorFrom(blocks[0]));
    const second = annotationFor(8, blockAnchorFrom(blocks[0]));

    const attached = applyAnnotationHighlights(root, [first, second], blocks);

    expect(blocks[0].element.classList.contains('annotation-highlighted')).toBe(true);
    expect(blocks[0].element.getAttribute('data-annotation-ids')).toBe('7,8');
    expect(attached.attachments.get(blocks[0].model.id)?.map((annotation) => annotation.id)).toEqual([
      7, 8,
    ]);
    expect(blocks[1].element.classList.contains('annotation-highlighted')).toBe(false);
  });

  it('highlights text segments and resolves them through the Anchor resolver', () => {
    const root = createRoot('<p>The quick brown fox.</p>');
    const blocks = assignBlockAnchors(root);
    ensureBlockMarkers(blocks);
    const annotation: Annotation = {
      id: 9,
      projectId: 1,
      relativePath: 'doc.md',
      anchor: {
        version: 1,
        segments: [
          {
            kind: 'text',
            blockHash: blocks[0].model.id,
            blockText: blocks[0].model.text,
            blockType: 'p',
            headingPath: [],
            quote: 'quick brown',
            prefix: 'The ',
            suffix: ' fox.',
          },
        ],
      },
      snapshot: null,
      resolved: false,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
      notes: [],
    };

    const attached = applyAnnotationHighlights(root, [annotation], blocks);

    const marks = root.querySelectorAll('mark[data-annotation-id="9"]');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe('quick brown');
    expect(blocks[0].element.querySelector('.annotation-marker')?.classList.contains('has-annotation')).toBe(true);
    expect(attached.attachments.get(blocks[0].model.id)?.[0]?.id).toBe(9);
  });

  it('reports Outdated annotations with their snapshot and no highlight', () => {
    const root = createRoot('<p>current text</p>');
    const blocks = assignBlockAnchors(root);
    const annotation: Annotation = {
      id: 10,
      projectId: 1,
      relativePath: 'doc.md',
      anchor: {
        version: 1,
        segments: [
          {
            kind: 'text',
            blockHash: 'gone',
            blockText: 'current text',
            blockType: 'p',
            headingPath: [],
            quote: 'vanished words',
            prefix: '',
            suffix: '',
          },
        ],
      },
      snapshot: null,
      resolved: false,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
      notes: [],
    };

    const applied = applyAnnotationHighlights(root, [annotation], blocks);

    expect(root.querySelector('mark[data-annotation-id="10"]')).toBeNull();
    expect(blocks[0].element.classList.contains('annotation-highlighted')).toBe(false);
    expect(applied.attachments.size).toBe(0);
    // The resolver's snapshot drives the Outdated popover; the annotation is
    // never silently attached to unrelated content.
    const outdated = resolveOutdated(
      blocks.map((block) => block.model),
      [annotation]
    );
    expect(outdated.get(10)).toBe('vanished words');
  });

  it('does not report resolved annotations as Outdated', () => {
    const root = createRoot('<p>Still here</p>');
    const blocks = assignBlockAnchors(root);
    const annotation = annotationFor(12, blockAnchorFrom(blocks[0]));

    const applied = applyAnnotationHighlights(root, [annotation], blocks);

    expect(
      resolveOutdated(
        blocks.map((block) => block.model),
        [annotation]
      ).size
    ).toBe(0);
    expect(applied.attachments.get(blocks[0].model.id)?.[0]?.id).toBe(12);
  });

  it('finds search matches inside text that is also annotated', () => {
    const root = createRoot('<p>alpha beta gamma</p>');
    const blocks = assignBlockAnchors(root);
    ensureBlockMarkers(blocks);
    const annotation: Annotation = {
      id: 11,
      projectId: 1,
      relativePath: 'doc.md',
      anchor: {
        version: 1,
        segments: [
          {
            kind: 'text',
            blockHash: blocks[0].model.id,
            blockText: blocks[0].model.text,
            blockType: 'p',
            headingPath: [],
            quote: 'beta',
            prefix: 'alpha ',
            suffix: ' gamma',
          },
        ],
      },
      snapshot: null,
      resolved: false,
      createdAt: '2026-01-01 00:00:00',
      updatedAt: '2026-01-01 00:00:00',
      notes: [],
    };

    const applied = applySearchAndAnnotationHighlights(
      root,
      'beta',
      [annotation],
      blocks
    );

    expect(applied.searchMatches).toHaveLength(1);
    expect(applied.searchMatches[0].textContent).toBe('beta');
    expect(root.querySelector('mark[data-annotation-id="11"]')?.textContent).toBe('beta');
    expect(root.textContent).toBe('alpha beta gamma');
  });

  it('reports Outdated status even when no highlights are drawn', () => {
    const root = createRoot('<p>current text</p>');
    const blocks = assignBlockAnchors(root);
    const gone = annotationFor(13, {
      version: 1,
      segments: [
        {
          kind: 'text',
          blockHash: 'gone',
          blockText: 'current text',
          blockType: 'p',
          headingPath: [],
          quote: 'vanished words',
          prefix: '',
          suffix: '',
        },
      ],
    });
    const active = annotationFor(14, blockAnchorFrom(blocks[0]));

    // Hidden reading mode passes no annotations to the decoration pass, but
    // status must still be computed over every annotation.
    const outdated = resolveOutdated(
      blocks.map((block) => block.model),
      [gone, active]
    );

    expect(outdated.get(13)).toBe('vanished words');
    expect(outdated.has(14)).toBe(false);
  });

  it('attaches annotations by block hash and clears stale attachments', () => {
    const root = createRoot('<p>alpha</p><p>beta</p>');
    const blocks = assignBlockAnchors(root);
    const annotation = annotationFor(7, blockAnchorFrom(blocks[0]));

    applyAnnotationHighlights(root, [annotation], blocks);

    expect(blocks[0].element.classList.contains('annotation-highlighted')).toBe(true);
    expect(blocks[0].element.getAttribute('data-annotation-id')).toBe('7');
    expect(blocks[1].element.classList.contains('annotation-highlighted')).toBe(false);

    applyAnnotationHighlights(root, [], blocks);

    expect(blocks[0].element.classList.contains('annotation-highlighted')).toBe(false);
    expect(blocks[0].element.hasAttribute('data-annotation-id')).toBe(false);
  });

  it('dims a mixed block only when every attached annotation is Resolved', () => {
    const root = createRoot('<p>alpha beta</p>');
    const blocks = assignBlockAnchors(root);
    ensureBlockMarkers(blocks);
    const blockModel = blocks[0].model;

    const blockAnnotation: Annotation = {
      ...annotationFor(20, blockAnchorFrom(blocks[0])),
      resolved: true,
    };
    const textAnnotation: Annotation = {
      ...annotationFor(21, {
        version: 1,
        segments: [
          {
            kind: 'text',
            blockHash: blockModel.id,
            blockText: blockModel.text,
            blockType: 'p',
            headingPath: [],
            quote: 'beta',
            prefix: 'alpha ',
            suffix: '',
          },
        ],
      }),
      resolved: false,
    };

    applyAnnotationHighlights(root, [blockAnnotation, textAnnotation], blocks);

    // Mixed threads: the block stays live so the Active thread is not dimmed.
    expect(blocks[0].element.classList.contains('annotation-highlighted')).toBe(true);
    expect(blocks[0].element.classList.contains('annotation-resolved')).toBe(false);
    expect(
      blocks[0].element.querySelector('.annotation-marker')?.classList.contains('resolved')
    ).toBe(false);

    // Resolving the remaining thread dims the block and its marker.
    applyAnnotationHighlights(
      root,
      [blockAnnotation, { ...textAnnotation, resolved: true }],
      blocks
    );

    expect(blocks[0].element.classList.contains('annotation-resolved')).toBe(true);
    expect(
      blocks[0].element.querySelector('.annotation-marker')?.classList.contains('resolved')
    ).toBe(true);
  });
});

function annotationFor(id: number, anchor: Annotation['anchor']): Annotation {
  return {
    id,
    projectId: 1,
    relativePath: 'doc.md',
    anchor,
    snapshot: null,
    resolved: false,
    createdAt: '2026-01-01 00:00:00',
    updatedAt: '2026-01-01 00:00:00',
    notes: [],
  };
}
