import { buildSourceProjection } from '../../utils/sourceMarkdownBlocks';
import { hashBlockContent } from '../../utils/blockModel';
import { resolveAnchor } from '../../utils/anchorResolver';
import { locateAnchorInSource } from '../../utils/sourceAnchorLocator';
import { assignBlockAnchors } from '../../utils/annotationBlocks';
import {
  createMarkdownPipeline,
  sanitizeMarkdownHtml,
} from '../../utils/sanitizedMarkdown';
import type { BlockModel } from '../../utils/blockModel';

// The agent CLI is a zero-dependency runtime `.mjs` file with no bundled type
// declarations. Tests import its exported pure functions directly; Vitest
// transpiles the import, so a permissive module type is enough here.
// @ts-expect-error - omk.mjs intentionally ships without TypeScript types.
import * as omk from '../../../../skills/openmkview-annotations/scripts/omk.mjs';

interface OmkModule {
  normalizeBlockText: (text: string) => string;
  hashBlockContent: (input: string) => string;
  parseMarkdownBlocks: (
    markdown: string
  ) => { id: string; type: string; text: string; headingPath: string[] }[];
  buildAnchorFromMarkdown: (
    markdown: string,
    quote?: string | null
  ) => { version: number; segments: Record<string, unknown>[] };
  anchorIsOutdated: (
    markdown: string,
    anchor: { version: number; segments: Record<string, unknown>[] } | null
  ) => boolean;
  writeIdentity: (options: {
    author?: string;
    human?: boolean;
  }) => { author: string; isAgent: boolean };
  normalizeProject: (row: Record<string, unknown>) => {
    id: number;
    name: string;
    path: string;
    isOpen: boolean;
    createdAt: string | null;
    lastOpenedAt: string | null;
    color: string | null;
    icon: string | null;
  } | null;
  projectMatchesFor: (
    directory: string,
    projects: { id: number; name: string; path: string }[]
  ) => {
    project: { id: number; name: string; path: string };
    relation: 'root' | 'inside';
  }[];
}

const cli = omk as unknown as OmkModule;

/**
 * Builds the block model the frontend resolver sees, from the same raw
 * Markdown. This deliberately uses the frontend's own source projection and
 * hash formula (not the CLI parser) so the assertion is independent of the
 * code under test.
 */
function frontendBlocks(markdown: string): BlockModel[] {
  const projection = buildSourceProjection(markdown);
  const occurrences = new Map<string, number>();

  return projection.blocks
    .filter((block) => block.type !== 'frontmatter')
    .map((block) => {
      const key = `${block.type}\u0001${block.text}`;
      const occurrence = occurrences.get(key) ?? 0;
      occurrences.set(key, occurrence + 1);
      return {
        id: `blk-${hashBlockContent(`${key}\u0001${occurrence}`)}`,
        type: block.type,
        text: block.text,
        headingPath: block.headingPath,
      };
    });
}

function expectResolved(markdown: string, anchor: ReturnType<OmkModule['buildAnchorFromMarkdown']>) {
  const resolution = resolveAnchor(frontendBlocks(markdown), anchor as never);
  expect(resolution.status).toBe('resolved');
  if (resolution.status !== 'resolved') throw new Error('expected resolved anchor');
  return resolution;
}

/**
 * The real Preview block model: render Markdown exactly as the document view
 * does, then run the render pass that assigns block ids/heading paths. This
 * proves CLI anchors land Active against the actual DOM pipeline, not only
 * against the Source-view projection.
 */
function renderedBlocks(markdown: string): BlockModel[] {
  const html = sanitizeMarkdownHtml(
    createMarkdownPipeline().parse(markdown) as string
  );
  const root = document.createElement('div');
  root.innerHTML = html;
  return assignBlockAnchors(root).map((block) => block.model);
}

function expectResolvedInPreview(
  markdown: string,
  anchor: ReturnType<OmkModule['buildAnchorFromMarkdown']>
) {
  const resolution = resolveAnchor(renderedBlocks(markdown), anchor as never);
  expect(resolution.status).toBe('resolved');
  return resolution;
}

/* -------------------------------------------------------------------------- *
 * Outdated judgment parity helpers
 *
 * Anchors are built the way the web builds them: a whole-block anchor for a
 * rendered block, and text anchors cut from its text with the 48 characters
 * before and after the quote as context. The same anchors are judged against
 * the fixture and three mutated documents by all three implementations.
 * -------------------------------------------------------------------------- */

const QUOTE_CONTEXT = 48;

type RenderedBlock = ReturnType<typeof renderedBlocks>[number];
type TestAnchor = { version: number; segments: Record<string, unknown>[] };

function wholeBlockAnchor(block: RenderedBlock): TestAnchor {
  return {
    version: 1,
    segments: [
      {
        kind: 'block',
        blockHash: block.id,
        blockText: block.text,
        blockType: block.type,
        headingPath: block.headingPath,
      },
    ],
  };
}

function textAnchors(block: RenderedBlock): TestAnchor[] {
  const text = block.text;
  if (text.length === 0) return [];

  const quoteLength = Math.min(12, text.length);
  const starts = new Set([
    0,
    Math.floor((text.length - quoteLength) / 2),
    text.length - quoteLength,
  ]);
  const anchors: TestAnchor[] = [];

  for (const candidate of [...starts].sort((left, right) => left - right)) {
    let start = candidate;
    let end = Math.min(text.length, candidate + quoteLength);
    while (start < end && /\s/.test(text[start])) start += 1;
    while (end > start && /\s/.test(text[end - 1])) end -= 1;
    if (start >= end) continue;

    anchors.push({
      version: 1,
      segments: [
        {
          kind: 'text',
          blockHash: block.id,
          blockText: text,
          blockType: block.type,
          headingPath: block.headingPath,
          quote: text.slice(start, end),
          prefix: text.slice(Math.max(0, start - QUOTE_CONTEXT), start),
          suffix: text.slice(end, Math.min(text.length, end + QUOTE_CONTEXT)),
        },
      ],
    });
  }

  return anchors;
}

interface RawBlockSpan {
  startLine: number;
  endLine: number;
  text: string;
}

/** Source line spans for the same blocks, in the same order. */
function rawBlockSpans(markdown: string): RawBlockSpan[] {
  return buildSourceProjection(markdown)
    .blocks.filter((block) => block.type !== 'frontmatter')
    .map(({ startLine, endLine, text }) => ({ startLine, endLine, text }));
}

/** Replaces one word of the anchored block in the raw Markdown. */
function replaceOneWord(markdown: string, span: RawBlockSpan): string {
  const lines = markdown.split(/\r\n?|\n/);
  const start = span.startLine - 1;
  const end = span.endLine - 1;

  const replaceFirst = (lineIndex: number, pattern: RegExp): boolean => {
    const match = pattern.exec(lines[lineIndex]);
    if (!match) return false;
    const replacement = match[0] === 'changedword' ? 'otherword' : 'changedword';
    lines[lineIndex] =
      lines[lineIndex].slice(0, match.index) +
      replacement +
      lines[lineIndex].slice(match.index + match[0].length);
    return true;
  };

  // Prefer a word that survives into the rendered text, so the edit actually
  // touches what the anchor sees; fall back to any word on the raw lines.
  const tokens = span.text.match(/[\p{L}\p{N}]+/gu) ?? [];
  for (const token of tokens) {
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (let index = start; index <= end; index += 1) {
      if (lines[index].includes(token) && replaceFirst(index, new RegExp(escaped, 'u'))) {
        return lines.join('\n');
      }
    }
  }

  for (let index = start; index <= end; index += 1) {
    if (replaceFirst(index, /[\p{L}\p{N}]+/u)) return lines.join('\n');
  }

  return markdown;
}

/** Duplicates the anchored block's raw lines right below themselves. */
function duplicateBlock(markdown: string, span: RawBlockSpan): string {
  const lines = markdown.split(/\r\n?|\n/);
  const start = span.startLine - 1;
  const end = span.endLine - 1;
  // A container that renders no annotatable block forces a second block for
  // constructs that a blank line cannot separate (list items of the same kind,
  // indented code); it is invisible in all three block models. The trailing
  // blank line closes the raw HTML block so the duplicate starts fresh.
  lines.splice(end + 1, 0, '', '<div></div>', '', ...lines.slice(start, end + 1));
  return lines.join('\n');
}

/** Removes the anchored block's raw lines. */
function removeBlock(markdown: string, span: RawBlockSpan): string {
  const lines = markdown.split(/\r\n?|\n/);
  lines.splice(span.startLine - 1, span.endLine - span.startLine + 1);
  return lines.join('\n');
}

/**
 * The source span that owns the block. A fenced code block's projection span
 * covers only its content lines, so the fences are added back for duplication
 * and removal.
 */
function owningSpan(
  markdown: string,
  span: RawBlockSpan,
  type: string
): RawBlockSpan {
  if (type !== 'code') return span;

  const lines = markdown.split(/\r\n?|\n/);
  const fence = /^\s{0,3}(`{3,}|~{3,})/;
  const before = lines[span.startLine - 2];
  const after = lines[span.endLine];
  if (before !== undefined && fence.test(before) && after !== undefined && fence.test(after)) {
    return { ...span, startLine: span.startLine - 1, endLine: span.endLine + 1 };
  }
  return span;
}

describe('omk.mjs anchor construction', () => {
  it('hashes block ids exactly like the render pass (FNV-1a + occurrence)', () => {
    const markdown = 'Same.\n\nSame.\n\n# Heading\n\nDifferent.';
    const cliBlocks = cli.parseMarkdownBlocks(markdown);
    const frontend = frontendBlocks(markdown);

    expect(cliBlocks.map((block) => block.id)).toEqual(
      frontend.map((block) => block.id)
    );
    expect(cliBlocks.map((block) => [block.type, block.text, block.headingPath])).toEqual(
      frontend.map((block) => [block.type, block.text, block.headingPath])
    );
    // Two identical blocks must carry different occurrence hashes.
    expect(cliBlocks[0].id).not.toBe(cliBlocks[1].id);
    // And the exported primitives agree with the frontend's implementation.
    expect(cli.normalizeBlockText('  a \n\t b  ')).toBe('a b');
    expect(cli.hashBlockContent('abc')).toBe(hashBlockContent('abc'));
  });

  it('resolves a quote taken from the middle of a paragraph', () => {
    const markdown = [
      '# Guide',
      '',
      'The quick brown fox jumps over the lazy dog and keeps running.',
      '',
    ].join('\n');

    const anchor = cli.buildAnchorFromMarkdown(markdown, 'quick brown');
    expect(anchor.version).toBe(1);
    expect(anchor.segments).toHaveLength(1);
    expect(anchor.segments[0]).toMatchObject({
      kind: 'text',
      blockType: 'p',
      blockText: 'The quick brown fox jumps over the lazy dog and keeps running.',
      quote: 'quick brown',
      prefix: 'The ',
    });

    const resolution = expectResolved(markdown, anchor);
    const segment = resolution.segments[0];
    expect(segment.kind).toBe('text');
    if (segment.kind === 'text') {
      expect(segment.quote).toBe('quick brown');
    }
  });

  it('resolves a quote in a paragraph nested under headings', () => {
    const markdown = [
      '# Guide',
      '',
      '## Setup',
      '',
      'Install the dependencies before starting the development server.',
      '',
      '### Details',
      '',
      'The server listens on port four five six seven by default.',
      '',
    ].join('\n');

    const anchor = cli.buildAnchorFromMarkdown(markdown, 'development server');
    expect(anchor.segments[0].headingPath).toEqual(['Guide', 'Setup']);

    const resolution = expectResolved(markdown, anchor);
    const block = frontendBlocks(markdown).find(
      (candidate) => candidate.id === resolution.segments[0].blockId
    );
    expect(block?.headingPath).toEqual(['Guide', 'Setup']);
  });

  it('resolves a quote inside a fenced code block', () => {
    const markdown = [
      '# Commands',
      '',
      '```bash',
      'npm install openmkview',
      'npm run dev',
      '```',
      '',
    ].join('\n');

    const anchor = cli.buildAnchorFromMarkdown(markdown, 'npm install openmkview');
    expect(anchor.segments[0]).toMatchObject({
      kind: 'text',
      blockType: 'code',
      blockText: 'npm install openmkview npm run dev',
    });

    const resolution = expectResolved(markdown, anchor);
    expect(resolution.segments).toHaveLength(1);
  });

  it('resolves one of two duplicate paragraphs by heading context', () => {
    const markdown = [
      '# Intro',
      '',
      'Alpha beta gamma is a repeated sentence.',
      '',
      '# Details',
      '',
      'Alpha beta gamma is a repeated sentence.',
      '',
    ].join('\n');

    const anchor = cli.buildAnchorFromMarkdown(markdown, 'Alpha beta gamma');
    expect(anchor.segments[0].headingPath).toEqual(['Intro']);

    const resolution = expectResolved(markdown, anchor);
    const blocks = frontendBlocks(markdown);
    const resolvedBlock = blocks.find(
      (block) => block.id === resolution.segments[0].blockId
    );
    expect(resolvedBlock?.headingPath).toEqual(['Intro']);
  });

  it('normalizes whitespace in the quote and stores the exact block slice', () => {
    const markdown = [
      '# Whitespace',
      '',
      'The   rendered   text has  collapsed spacing.',
      '',
    ].join('\n');

    const anchor = cli.buildAnchorFromMarkdown(
      markdown,
      'The rendered\ntext has collapsed'
    );
    expect(anchor.segments[0]).toMatchObject({
      kind: 'text',
      quote: 'The rendered text has collapsed',
    });

    expectResolved(markdown, anchor);
  });

  it('emits a whole-block anchor when the quote covers the entire block', () => {
    const markdown = [
      '# Title',
      '',
      'A standalone paragraph.',
      '',
    ].join('\n');

    const anchor = cli.buildAnchorFromMarkdown(markdown, 'A standalone paragraph.');
    expect(anchor.segments).toHaveLength(1);
    expect(anchor.segments[0]).toMatchObject({
      kind: 'block',
      blockText: 'A standalone paragraph.',
      blockType: 'p',
      headingPath: ['Title'],
    });

    expectResolved(markdown, anchor);
  });

  it('emits a whole-file anchor covering every block when the quote is omitted', () => {
    const markdown = [
      '# One',
      '',
      'First paragraph.',
      '',
      '## Two',
      '',
      'Second paragraph.',
      '',
    ].join('\n');

    const anchor = cli.buildAnchorFromMarkdown(markdown);
    expect(anchor.segments).toHaveLength(4);
    expect(anchor.segments.every((segment) => segment.kind === 'block')).toBe(true);

    const resolution = expectResolved(markdown, anchor);
    expect(resolution.segments).toHaveLength(4);
  });

  it('rejects a quote that is not present in the file', () => {
    expect(() =>
      cli.buildAnchorFromMarkdown('# Title\n\nHello world.', 'missing text')
    ).toThrow(/not found/i);
  });

  it('resolves through the real rendered Preview block model', () => {
    const markdown = [
      '# Guide',
      '',
      'The quick brown fox jumps over the lazy dog.',
      '',
      '## Setup',
      '',
      'Install the dependencies and run the development server.',
      '',
      '```bash',
      'npm install openmkview',
      'npm run dev',
      '```',
      '',
      'A standalone paragraph.',
      '',
    ].join('\n');

    for (const quote of [
      'quick brown fox',
      'development server',
      'npm install openmkview',
      'A standalone paragraph.',
    ]) {
      expectResolvedInPreview(markdown, cli.buildAnchorFromMarkdown(markdown, quote));
    }
  });

  it('mirrors rendered soft breaks, list continuations, setext headings, tables, and images', () => {
    // `breaks: true` turns soft line breaks into <br> (no text node), so
    // wrapped prose concatenates without a space. Lists keep a space only
    // between items; table cells keep one space; image alt text is not text.
    const markdown = [
      '# Wrapped prose',
      '',
      'The quick brown',
      'fox jumps over',
      'the lazy dog.',
      '',
      '## Quote',
      '',
      '> quote first line',
      '> quote second line',
      '',
      '## List',
      '',
      '- item first line',
      '  continuation line',
      '- second item',
      '',
      '## Table',
      '',
      '| A | B |',
      '|---|---|',
      '| C | D |',
      '',
      'Setext first line',
      'continued',
      '===',
      '',
      '## Images',
      '',
      'Text before ![alt text](pic.png) text after.',
      '',
    ].join('\n');

    const cliBlocks = cli.parseMarkdownBlocks(markdown).map(
      ({ id, type, text, headingPath }) => ({ id, type, text, headingPath })
    );
    const rendered = renderedBlocks(markdown).map(
      ({ id, type, text, headingPath }) => ({ id, type, text, headingPath })
    );
    expect(cliBlocks).toEqual(rendered);

    for (const quote of [
      'brownfox', // wrapped paragraph: no separator at the soft break
      'linequote', // wrapped blockquote: no separator
      'linecontinuation', // list item continuation: no separator
      'first linecontinued', // multi-line setext heading
      'C D', // table cells are space-separated
      'before text after', // image alt text is dropped
    ]) {
      expectResolvedInPreview(markdown, cli.buildAnchorFromMarkdown(markdown, quote));
    }
  });
});

describe('omk.mjs block-model parity with the renderer', () => {
  interface ParityModel {
    type: string;
    text: string;
    headingPath: string[];
  }

  function preview(markdown: string): ParityModel[] {
    return renderedBlocks(markdown).map(({ type, text, headingPath }) => ({
      type,
      text,
      headingPath,
    }));
  }

  function projection(markdown: string): ParityModel[] {
    return buildSourceProjection(markdown)
      .blocks.filter((block) => block.type !== 'frontmatter')
      .map(({ type, text, headingPath }) => ({ type, text, headingPath }));
  }

  function mirror(markdown: string): ParityModel[] {
    return cli
      .parseMarkdownBlocks(markdown)
      .map(({ type, text, headingPath }) => ({ type, text, headingPath }));
  }

  // Each fixture pins one construct the renderer defines. The three block
  // models — the Preview render pass, the frontend projection and the CLI
  // mirror — must produce the same type, text and heading path for it.
  const fixtures: { name: string; markdown: string }[] = [
    {
      name: 'tight list continuation and sibling item',
      markdown: ['- aaa', '  bbb', '- ccc', ''].join('\n'),
    },
    {
      name: 'blank line between items makes the list loose',
      markdown: ['- aaa', '', '- ccc', ''].join('\n'),
    },
    {
      name: 'nested bullets with a soft continuation',
      markdown: ['- aaa', '  - bbb', '  - ccc', '    ddd', '- eee', ''].join('\n'),
    },
    {
      name: 'same-bullet nested list inside an item',
      markdown: ['- aaa', '  - bbb', '  * ccc', '- ddd', ''].join('\n'),
    },
    {
      name: 'fenced code directly after the item text',
      markdown: ['- aaa', '  ```', '  x', '  y', '  ```', '- ccc', ''].join('\n'),
    },
    {
      name: 'fenced code after a blank line inside an item',
      markdown: ['- aaa', '', '  ```', '  x', '  y', '  ```', '- ccc', ''].join('\n'),
    },
    {
      name: 'indented code inside an item',
      markdown: ['- aaa', '', '      indented code', '', '- ccc', ''].join('\n'),
    },
    {
      name: 'loose item with several paragraphs',
      markdown: [
        '- aaa',
        '',
        '  second paragraph',
        '  continued',
        '',
        '  third',
        '- ccc',
        '',
      ].join('\n'),
    },
    {
      name: 'task list checkboxes contribute no text',
      markdown: ['- [ ] **Step 1: Create** the file', '- [x] done thing', ''].join('\n'),
    },
    {
      name: 'blockquote and heading inside a tight item',
      markdown: [
        '- aaa',
        '  > quoted line',
        '  > second',
        '  ### Heading in item',
        '  text after',
        '- ccc',
        '',
      ].join('\n'),
    },
    {
      name: 'lazy continuation joins the list',
      markdown: ['- aaa', 'paragraph after list', ''].join('\n'),
    },
    {
      name: 'nested ordered list',
      markdown: ['1. one', '   1. inner', '   2. inner two', '2. two', ''].join('\n'),
    },
    {
      name: 'blockquote with a heading and soft breaks',
      markdown: ['> # Title in quote', '> quoted text', '> lazy line', '', '> second paragraph', ''].join(
        '\n'
      ),
    },
    {
      name: 'soft and hard breaks add no whitespace',
      markdown: [
        'The quick brown',
        'fox jumps over',
        'the lazy dog.',
        '',
        'text with  ',
        'hard break and\\',
        'another hard break',
        'end',
        '',
      ].join('\n'),
    },
    {
      name: 'inline code is verbatim, including angle brackets',
      markdown: ['Run `npm test` and `AppResult<T>` and `a \\| b` and ``x ` y``.', ''].join('\n'),
    },
    {
      name: 'link labels stay raw and images contribute nothing',
      markdown: [
        '[a *link* with `code`](http://x) and ![alt text](pic.png) and before ![i](x) after.',
        '',
        '![only image](x.png)',
        '',
      ].join('\n'),
    },
    {
      name: 'reference links resolve only with a definition',
      markdown: [
        'See [label][ref] and [missing][nope] and [label][].',
        '',
        '[ref]: https://example.com/there',
        '',
      ].join('\n'),
    },
    {
      name: 'autolinks and raw HTML tags',
      markdown: [
        '<https://example.com/a?b=1> and <b>bold</b> <span class="x">spanned</span> <T> <not a tag> <功能描述> and text <!-- comment --> after.',
        '',
      ].join('\n'),
    },
    {
      name: 'entities and backslash escapes',
      markdown: [
        'AT&amp;T &amp; 5 &lt; 6 &#169; &copy; \\*escaped\\* \\`tick\\`.',
        '',
      ].join('\n'),
    },
    {
      name: 'emphasis flanking with Unicode punctuation and unpaired markers',
      markdown: [
        '**语言标签显示**：值 and 注意**语言**：值 and 零增长* 和 a * b 和 *paired* and a*b*c and a_b_c and ~one~ ~~two~~.',
        '',
      ].join('\n'),
    },
    {
      name: 'tables with escaped pipes and raw link text',
      markdown: [
        '| A | B |',
        '|---|---|',
        '| `x \\| y` | [l *t*](u) and `code` |',
        '| *em* | **strong** |',
        '',
      ].join('\n'),
    },
    {
      name: 'single-column table',
      markdown: ['| A |', '|---|', '| value |', ''].join('\n'),
    },
    {
      name: 'numbered heading keeps its number',
      markdown: ['### 2. Title', ''].join('\n'),
    },
    {
      name: 'multi-line setext heading',
      markdown: ['text', 'Second setext', '---', '', '# Setext heading', '===', ''].join('\n'),
    },
    {
      name: 'a list interrupts a paragraph; an ordered item starting at 2 does not',
      markdown: [
        'text before',
        '- list interrupting paragraph',
        '',
        'paragraph',
        '2. not a list item continuation',
        '',
      ].join('\n'),
    },
    {
      name: 'raw HTML container hides nested blocks and headings',
      markdown: [
        '<div align="center">',
        '',
        '# Title in div',
        '',
        'text in div',
        '',
        '</div>',
        '',
        '## After',
        '',
      ].join('\n'),
    },
    {
      name: 'link reference definitions produce no block',
      markdown: ['[ref]: https://example.com/there', '', 'After the definition.', ''].join('\n'),
    },
    {
      name: 'tab and space indented code form one block',
      markdown: ['\ttab indented code after tab line', '', '    4 space code', ''].join('\n'),
    },
    {
      name: 'a tab may follow the list marker',
      markdown: ['-\titem with tab after marker', '-\tnext', ''].join('\n'),
    },
    {
      name: 'a list item separates indented continuation columns',
      markdown: ['- key. line one', '    line with two extra', '      line with four extra', ''].join(
        '\n'
      ),
    },
    {
      name: 'heading paths use ancestors only, and pop same-level headings',
      markdown: [
        '# A',
        '',
        '## B',
        '',
        'text under B',
        '',
        '### C',
        '',
        'more',
        '',
        '## D',
        '',
        'last',
        '',
      ].join('\n'),
    },
    {
      name: 'a same-level heading pops the previous heading from the path',
      markdown: ['# One', '', '# Two', '', 'under two', ''].join('\n'),
    },
  ];

  it.each(fixtures)('$name', ({ markdown }) => {
    const expected = preview(markdown);
    expect(projection(markdown)).toEqual(expected);
    expect(mirror(markdown)).toEqual(expected);
  });

  // For every fixture and every rendered block, judge the same Anchors the
  // web builds against four documents with all three implementations. They
  // must agree on the boolean: the CLI module, the Source-view locator, and
  // the Preview resolver over the rendered block model.
  describe('outdated judgment parity', () => {
    it.each(fixtures)('$name', ({ markdown }) => {
      const blocks = renderedBlocks(markdown);
      const spans = rawBlockSpans(markdown);
      // The block-model parity assertions above guarantee this alignment; if
      // it ever breaks, the mutations would silently target the wrong lines.
      expect(spans).toHaveLength(blocks.length);

      let judgments = 0;

      blocks.forEach((block, index) => {
        const span = spans[index];
        const owned = owningSpan(markdown, span, block.type);
        const documents: Record<string, string> = {
          unchanged: markdown,
          replaced: replaceOneWord(markdown, span),
          duplicated: duplicateBlock(markdown, owned),
          removed: removeBlock(markdown, owned),
        };
        const previews: Record<string, BlockModel[]> = {
          unchanged: blocks,
          replaced: renderedBlocks(documents.replaced),
          duplicated: renderedBlocks(documents.duplicated),
          removed: renderedBlocks(documents.removed),
        };
        const anchors = [wholeBlockAnchor(block), ...textAnchors(block)];
        const label = `${block.type} ${JSON.stringify(block.text)}`;

        for (const [documentName, document] of Object.entries(documents)) {
          for (const anchor of anchors) {
            const fromCli = cli.anchorIsOutdated(document, anchor);
            const fromSource =
              locateAnchorInSource(document, anchor as never).status ===
              'outdated';
            const fromPreview =
              resolveAnchor(previews[documentName], anchor as never).status ===
              'outdated';

            expect(fromCli, `${documentName}: ${label} (source)`).toBe(fromSource);
            expect(fromCli, `${documentName}: ${label} (preview)`).toBe(
              fromPreview
            );
            judgments += 1;
          }
        }
      });

      expect(judgments).toBeGreaterThan(0);
    });
  });
});

describe('omk.mjs write identity', () => {
  it('defaults writes to the agent voice', () => {
    expect(cli.writeIdentity({})).toEqual({ author: 'agent', isAgent: true });
    expect(cli.writeIdentity({ author: '  claude  ' })).toEqual({
      author: 'claude',
      isAgent: true,
    });
  });

  it('--human overrides the agent flag and the default author', () => {
    expect(cli.writeIdentity({ human: true })).toEqual({
      author: 'human',
      isAgent: false,
    });
    expect(cli.writeIdentity({ author: 'Jonas', human: true })).toEqual({
      author: 'Jonas',
      isAgent: false,
    });
  });
});

describe('omk.mjs project helpers', () => {
  it('normalizes a snake_case project row to camelCase', () => {
    const normalized = cli.normalizeProject({
      id: 1,
      path: '/work/docs',
      name: 'docs',
      created_at: '2026-11-18 12:46:30',
      last_opened_at: '2026-11-18 12:50:00',
      is_open: 1,
      color: null,
      icon: null,
    });

    expect(normalized).toEqual({
      id: 1,
      name: 'docs',
      path: '/work/docs',
      isOpen: true,
      createdAt: '2026-11-18 12:46:30',
      lastOpenedAt: '2026-11-18 12:50:00',
      color: null,
      icon: null,
    });
  });

  it('booleanizes isOpen from the snake_case wire field', () => {
    expect(
      cli.normalizeProject({ id: 2, name: 'closed', path: '/closed', is_open: 0 })
        ?.isOpen
    ).toBe(false);
    expect(
      cli.normalizeProject({ id: 3, name: 'open', path: '/open', is_open: 1 })
        ?.isOpen
    ).toBe(true);
  });

  it('finds the root, nested, and unrelated directories', () => {
    const projects = [
      { id: 1, name: 'repo', path: '/work/repo' },
      { id: 2, name: 'docs', path: '/work/repo/docs' },
      { id: 3, name: 'other', path: '/work/other' },
    ];

    expect(cli.projectMatchesFor('/work/repo', projects)).toEqual([
      { project: projects[0], relation: 'root' },
    ]);
    expect(cli.projectMatchesFor('/work/repo/docs', projects)).toEqual([
      { project: projects[1], relation: 'root' },
      { project: projects[0], relation: 'inside' },
    ]);
    expect(cli.projectMatchesFor('/work/repo/docs/guide', projects)).toEqual([
      { project: projects[1], relation: 'inside' },
      { project: projects[0], relation: 'inside' },
    ]);
    expect(cli.projectMatchesFor('/work/elsewhere', projects)).toEqual([]);
  });

  it('orders nested matches deepest first', () => {
    const projects = [
      { id: 1, name: 'repo', path: '/work/repo' },
      { id: 2, name: 'docs', path: '/work/repo/docs' },
      { id: 3, name: 'site', path: '/work/repo/docs/site' },
    ];

    expect(
      cli
        .projectMatchesFor('/work/repo/docs/site/assets', projects)
        .map((match) => match.project.id)
    ).toEqual([3, 2, 1]);
  });
});
