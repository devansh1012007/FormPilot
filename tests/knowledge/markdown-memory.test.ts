import { beforeEach, describe, expect, it } from 'vitest';
import { MarkdownMemory } from '../../src/knowledge/markdown-memory';
import type { KeyValueStore } from '../../src/shared/types';

class FakeKeyValueStore implements KeyValueStore {
  private readonly map = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.map.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.map.delete(key);
  }

  async keys(prefix?: string): Promise<string[]> {
    const all = [...this.map.keys()];
    return prefix ? all.filter((key) => key.startsWith(prefix)) : all;
  }
}

describe('MarkdownMemory', () => {
  let store: FakeKeyValueStore;
  let memory: MarkdownMemory;

  beforeEach(() => {
    store = new FakeKeyValueStore();
    memory = new MarkdownMemory(store);
  });

  describe('ensureDefaults', () => {
    it('creates the five default files with template content', async () => {
      await memory.ensureDefaults();
      const files = (await memory.listFiles()).sort();
      expect(files).toEqual([
        'education.md',
        'personal_information.md',
        'preferences.md',
        'professional_experience.md',
        'profile.md',
      ]);
      const profile = await memory.readFile('profile.md');
      expect(profile).toContain('# Profile');
      expect(profile).toContain('Name:');
      expect(profile).toContain('Email:');
    });

    it('does not overwrite existing files on a second call', async () => {
      await memory.ensureDefaults();
      await memory.writeFile('profile.md', '# Custom\nName: Bob\n');
      await memory.ensureDefaults();
      await expect(memory.readFile('profile.md')).resolves.toBe('# Custom\nName: Bob\n');
    });

    it('only creates files that are absent', async () => {
      await memory.writeFile('education.md', '# Custom Education\n');
      await memory.ensureDefaults();
      await expect(memory.readFile('education.md')).resolves.toBe('# Custom Education\n');
      await expect(memory.readFile('profile.md')).resolves.toContain('# Profile');
    });
  });

  describe('file operations', () => {
    it('reads written files and returns undefined for missing ones', async () => {
      await memory.writeFile('notes.md', 'Ideas: many');
      await expect(memory.readFile('notes.md')).resolves.toBe('Ideas: many');
      await expect(memory.readFile('nope.md')).resolves.toBeUndefined();
    });

    it('deletes files', async () => {
      await memory.writeFile('notes.md', 'Ideas: many');
      await memory.deleteFile('notes.md');
      await expect(memory.readFile('notes.md')).resolves.toBeUndefined();
      await expect(memory.listFiles()).resolves.toEqual([]);
    });

    it('exports and imports all files', async () => {
      await memory.writeFile('a.md', 'A: 1');
      await memory.writeFile('b.md', 'B: 2');
      const exported = await memory.exportAll();
      expect(exported).toEqual({ 'a.md': 'A: 1', 'b.md': 'B: 2' });

      const other = new MarkdownMemory(new FakeKeyValueStore());
      await other.importAll(exported);
      await expect(other.exportAll()).resolves.toEqual(exported);
    });
  });

  describe('getSnippets', () => {
    it('extracts key: value lines into snippets', async () => {
      await memory.writeFile('profile.md', 'Name: Alice\nEmail: a@b.c\n');
      const snippets = await memory.getSnippets();
      expect(snippets).toContainEqual({ file: 'profile.md', key: 'Name', value: 'Alice' });
      expect(snippets).toContainEqual({ file: 'profile.md', key: 'Email', value: 'a@b.c' });
    });

    it('ignores empty values from template placeholders', async () => {
      await memory.ensureDefaults();
      const snippets = await memory.getSnippets(['profile.md']);
      expect(snippets).toEqual([]);
    });

    it('scopes keys with ## section headings as Section.key', async () => {
      await memory.writeFile(
        'work.md',
        '## Job\nTitle: Engineer\nLocation: Berlin\n\n## Education\nDegree: MSc\n',
      );
      const snippets = await memory.getSnippets();
      expect(snippets).toContainEqual({ file: 'work.md', key: 'Job.Title', value: 'Engineer' });
      expect(snippets).toContainEqual({ file: 'work.md', key: 'Job.Location', value: 'Berlin' });
      expect(snippets).toContainEqual({ file: 'work.md', key: 'Education.Degree', value: 'MSc' });
    });

    it('skips comment lines starting with # or <!--', async () => {
      await memory.writeFile(
        'profile.md',
        [
          '# Title is not a value',
          '<!-- Email: hidden@example.com -->',
          '<!-- inline comment -->',
          'Phone: 555-0100',
        ].join('\n'),
      );
      const snippets = await memory.getSnippets();
      expect(snippets).toEqual([
        { file: 'profile.md', key: 'Phone', value: '555-0100' },
      ]);
    });

    it('supports keys with allowed special characters', async () => {
      await memory.writeFile('a.md', "Mother's Maiden Name: Smith\nDate of Birth: 1990-01-01\n");
      const snippets = await memory.getSnippets();
      expect(snippets).toContainEqual({
        file: 'a.md',
        key: "Mother's Maiden Name",
        value: 'Smith',
      });
      expect(snippets).toContainEqual({ file: 'a.md', key: 'Date of Birth', value: '1990-01-01' });
    });

    it('filters snippets to the requested files', async () => {
      await memory.writeFile('a.md', 'A: 1');
      await memory.writeFile('b.md', 'B: 2');
      const snippets = await memory.getSnippets(['a.md']);
      expect(snippets).toEqual([{ file: 'a.md', key: 'A', value: '1' }]);
    });

    it('returns snippets from all files when no filter is given', async () => {
      await memory.writeFile('a.md', 'A: 1');
      await memory.writeFile('b.md', 'B: 2');
      const snippets = await memory.getSnippets();
      expect(snippets).toHaveLength(2);
      expect(snippets.map((s) => s.file).sort()).toEqual(['a.md', 'b.md']);
    });

    it('skips files that do not exist', async () => {
      await memory.writeFile('a.md', 'A: 1');
      const snippets = await memory.getSnippets(['a.md', 'missing.md']);
      expect(snippets).toEqual([{ file: 'a.md', key: 'A', value: '1' }]);
    });
  });
});
