import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignal } from 'solid-js';
import { render } from '@solidjs/testing-library';
import type { FileTreeOptions } from '@pierre/trees';
import FileTree from '../components/FileTree';
import { fileStore } from '../stores/fileStore';
import type { FileNode } from '../types';

const treeMocks = vi.hoisted(() => ({
  options: [] as FileTreeOptions[],
  resetPaths: vi.fn(),
  render: vi.fn(),
  cleanUp: vi.fn(),
}));

vi.mock('@pierre/trees', () => ({
  FileTree: class {
    constructor(options: FileTreeOptions) {
      treeMocks.options.push(options);
    }

    resetPaths = treeMocks.resetPaths;
    render = treeMocks.render;
    cleanUp = treeMocks.cleanUp;
  },
}));

const deepTree: FileNode[] = [
  {
    id: 'docs',
    name: 'docs',
    path: 'docs',
    isFolder: true,
    children: [
      {
        id: 'docs/guides',
        name: 'guides',
        path: 'docs/guides',
        isFolder: true,
        children: [
          {
            id: 'docs/guides/setup.md',
            name: 'setup.md',
            path: 'docs/guides/setup.md',
            isFolder: false,
          },
        ],
      },
    ],
  },
];

function openMarkdown(path: string) {
  fileStore.openMarkdownFile({ content: '', fileName: path, path });
}

describe('FileTree active document expansion', () => {
  beforeEach(() => {
    fileStore.reset();
    treeMocks.options.length = 0;
    treeMocks.resetPaths.mockClear();
    treeMocks.render.mockClear();
    treeMocks.cleanUp.mockClear();
  });

  it('expands the current document ancestors on initialization and path reset', () => {
    openMarkdown('docs/guides/setup.md');
    const [nodes, setNodes] = createSignal(deepTree);

    render(() => <FileTree nodes={nodes()} onFileClick={() => {}} />);

    expect(treeMocks.options[0].initialExpandedPaths).toEqual(['docs/', 'docs/guides/']);

    setNodes([...deepTree]);

    expect(treeMocks.resetPaths).toHaveBeenLastCalledWith(expect.any(Array), {
      initialExpandedPaths: ['docs/', 'docs/guides/'],
    });
  });

  it('uses the latest document on refresh without resetting when it changes', () => {
    openMarkdown('docs/guides/setup.md');
    const [nodes, setNodes] = createSignal(deepTree);
    render(() => <FileTree nodes={nodes()} onFileClick={() => {}} />);
    treeMocks.resetPaths.mockClear();

    openMarkdown('docs/other/reference.md');

    expect(treeMocks.resetPaths).not.toHaveBeenCalled();

    setNodes([...deepTree]);

    expect(treeMocks.resetPaths).toHaveBeenLastCalledWith(expect.any(Array), {
      initialExpandedPaths: ['docs/', 'docs/other/'],
    });
  });
});
