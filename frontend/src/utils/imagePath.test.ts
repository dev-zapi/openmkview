import { describe, it, expect } from 'vitest';
import { resolveImagePath } from './markdown';
import { createMarkdownPipeline, sanitizeMarkdownHtml } from './sanitizedMarkdown';

describe('resolveImagePath', () => {
  it('should resolve relative path in same directory', () => {
    const result = resolveImagePath('docs/readme.md', 'image.png');
    expect(result).toBe('docs/image.png');
  });

  it('should resolve relative path with ./ prefix', () => {
    const result = resolveImagePath('docs/readme.md', './image.png');
    expect(result).toBe('docs/image.png');
  });

  it('should resolve relative path with ../ prefix', () => {
    const result = resolveImagePath('docs/sub/readme.md', '../image.png');
    expect(result).toBe('docs/image.png');
  });

  it('should resolve relative path with multiple ../', () => {
    const result = resolveImagePath('docs/sub/folder/readme.md', '../../image.png');
    expect(result).toBe('docs/image.png');
  });

  it('should handle file in root directory', () => {
    const result = resolveImagePath('readme.md', 'image.png');
    expect(result).toBe('image.png');
  });

  it('should handle nested directories', () => {
    const result = resolveImagePath('a/b/c/d/readme.md', '../../images/logo.png');
    expect(result).toBe('a/b/images/logo.png');
  });

  it('should preserve subdirectory in image path', () => {
    const result = resolveImagePath('docs/readme.md', 'assets/image.png');
    expect(result).toBe('docs/assets/image.png');
  });

  it('should handle relative path going to root', () => {
    const result = resolveImagePath('docs/sub/readme.md', '../../root-image.png');
    expect(result).toBe('root-image.png');
  });

  it('should handle complex relative paths', () => {
    const result = resolveImagePath('docs/guide/intro.md', '../assets/icons/logo.svg');
    expect(result).toBe('docs/assets/icons/logo.svg');
  });

  it('should handle ./ in middle of path', () => {
    const result = resolveImagePath('docs/readme.md', './subfolder/./image.png');
    expect(result).toBe('docs/subfolder/./image.png');
  });
});

describe('Markdown image URL rewrite rules', () => {
  function imageSrc(markdown: string, currentFilePath = 'docs/readme.md') {
    const pipeline = createMarkdownPipeline({ currentFilePath, projectId: 8 });
    const template = document.createElement('template');
    template.innerHTML = sanitizeMarkdownHtml(pipeline.parse(markdown) as string);
    return template.content.querySelector('img')?.getAttribute('src');
  }

  it.each([
    ['readme.md', './assets/2026-12-03-stage0-ui/06-product-tax-fields.png',
      'assets%2F2026-12-03-stage0-ui%2F06-product-tax-fields.png'],
    ['docs/readme.md', 'image.png', 'docs%2Fimage.png'],
    ['docs/sub/readme.md', '../image.png', 'docs%2Fimage.png'],
    ['docs/readme.md', '<images/my image.png>', 'docs%2Fimages%2Fmy%20image.png'],
  ])('rewrites a local image in %s (%s)', (file, href, encodedPath) => {
    expect(imageSrc(`![image](${href})`, file)).toBe(
      `/api/files/raw?relativePath=${encodedPath}&project_id=8`,
    );
  });

  it.each([
    'https://example.com/image.png',
    'data:image/png;base64,abc123',
    '//example.com/image.png',
  ])('preserves %s', (href) => {
    expect(imageSrc(`![image](${href})`)).toBe(href);
  });
});
