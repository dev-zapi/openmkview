import { describe, expect, it } from 'vitest';
import { buildSourceProjection } from '../../utils/sourceMarkdownBlocks';

/**
 * The projection's per-character line map must have exactly one entry per
 * UTF-16 unit of the block text, including astral characters (surrogate
 * pairs), or `locateAnchorInSource` reads `undefined` lines.
 */
describe('sourceMarkdownBlocks utils', () => {
  const astralCases: { name: string; markdown: string }[] = [
    { name: 'in a paragraph', markdown: ['A paragraph with a 📂 emoji.', ''].join('\n') },
    { name: 'in a list item', markdown: ['- first 📂 item', '- second ☕ item', ''].join('\n') },
    { name: 'in a fenced code block', markdown: ['```', 'const icon = "📂";', '```', ''].join('\n') },
  ];

  it.each(astralCases)('keeps lineOf aligned with text for astral characters $name', ({ markdown }) => {
    const blocks = buildSourceProjection(markdown).blocks;
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      expect(block.lineOf).toHaveLength(block.text.length);
    }
    // The astral character survives inside the block text.
    expect(blocks.some((block) => block.text.includes('📂'))).toBe(true);
  });

  it('ends a list at its last non-blank line, not the trailing blank lines', () => {
    const markdown = ['- one', '- two', '', '', '', 'paragraph after', ''].join('\n');
    const list = buildSourceProjection(markdown).blocks.find((block) => block.type === 'ul');

    expect(list).toBeDefined();
    expect(list?.startLine).toBe(1);
    expect(list?.endLine).toBe(2);
  });
});
