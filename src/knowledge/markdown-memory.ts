/**
 * Markdown-backed personal memory for FormPilot.
 *
 * Memory files live under the `memory/<name>` keys of the shared key/value
 * store. Each file is plain Markdown; the parser extracts `Key: value` lines
 * (optionally scoped by `## Section` headings) into {@link MemorySnippet}
 * objects that the answering engine can consult as facts about the user.
 */
import type { KeyValueStore, MemorySnippet } from '../shared/types';

/** Prefix under which every memory file is stored. */
const MEMORY_PREFIX = 'memory/';

/** A `Key: value` line; keys may contain letters, digits, spaces, `_`, `/`, `'` and `-`. */
const KEY_VALUE_PATTERN = /^([A-Za-z0-9 _/'-]+):\s*(.+)$/;
/** A `## Section` heading that scopes the `Key: value` lines that follow it. */
const SECTION_PATTERN = /^##\s+(.+?)\s*$/;

/** Default memory files created on first run, with commented template content. */
const DEFAULT_FILES: Record<string, string> = {
  'profile.md': [
    '# Profile',
    '<!-- Fill in one "Key: value" pair per line; lines starting with # or <!-- are ignored. -->',
    'Name: ',
    'Email: ',
    'Phone: ',
    'Location: ',
    '',
  ].join('\n'),
  'personal_information.md': [
    '# Personal Information',
    '<!-- Basic identity and contact details used when filling forms. -->',
    'Full Name: ',
    'Date of Birth: ',
    'Nationality: ',
    'Address: ',
    'City: ',
    'Postal Code: ',
    '',
  ].join('\n'),
  'education.md': [
    '# Education',
    '<!-- Academic history; use ## sections per institution. -->',
    '## Highest Education',
    'School: ',
    'Degree: ',
    'Field of Study: ',
    'Graduation Year: ',
    'GPA: ',
    '',
  ].join('\n'),
  'professional_experience.md': [
    '# Professional Experience',
    '<!-- Career history; use ## sections per role. -->',
    '## Current Role',
    'Job Title: ',
    'Company: ',
    'Start Date: ',
    'Location: ',
    'Key Skills: ',
    '',
  ].join('\n'),
  'preferences.md': [
    '# Preferences',
    '<!-- How FormPilot should behave when answering on your behalf. -->',
    'Answer Language: ',
    'Answer Tone: ',
    'Answer Length: ',
    'Units: ',
    'Date Format: ',
    '',
  ].join('\n'),
};

/**
 * Manages the user's Markdown memory files inside a {@link KeyValueStore}.
 */
export class MarkdownMemory {
  constructor(private readonly store: KeyValueStore) {}

  /**
   * Create the default memory files for any that are absent.
   * Existing files are never overwritten, so calling this repeatedly is safe.
   */
  async ensureDefaults(): Promise<void> {
    for (const [name, content] of Object.entries(DEFAULT_FILES)) {
      const existing = await this.store.get<string>(`${MEMORY_PREFIX}${name}`);
      if (existing === undefined) {
        await this.store.set(`${MEMORY_PREFIX}${name}`, content);
      }
    }
  }

  /** List all memory file names (without the `memory/` prefix). */
  async listFiles(): Promise<string[]> {
    const keys = await this.store.keys(MEMORY_PREFIX);
    return keys.map((key) => key.slice(MEMORY_PREFIX.length));
  }

  /** Read one memory file, or `undefined` when it does not exist. */
  async readFile(name: string): Promise<string | undefined> {
    return this.store.get<string>(`${MEMORY_PREFIX}${name}`);
  }

  /** Write (create or overwrite) one memory file. */
  async writeFile(name: string, content: string): Promise<void> {
    await this.store.set(`${MEMORY_PREFIX}${name}`, content);
  }

  /** Delete one memory file (no-op when absent). */
  async deleteFile(name: string): Promise<void> {
    await this.store.remove(`${MEMORY_PREFIX}${name}`);
  }

  /** Export every memory file as a `{ name: content }` record. */
  async exportAll(): Promise<Record<string, string>> {
    const names = await this.listFiles();
    const files: Record<string, string> = {};
    for (const name of names) {
      const content = await this.readFile(name);
      if (content !== undefined) files[name] = content;
    }
    return files;
  }

  /** Import (overwrite) the given memory files. */
  async importAll(files: Record<string, string>): Promise<void> {
    for (const [name, content] of Object.entries(files)) {
      await this.store.set(`${MEMORY_PREFIX}${name}`, content);
    }
  }

  /**
   * Extract {@link MemorySnippet} facts from the given memory files (all
   * files when `fileNames` is omitted). See {@link parseMemoryFile} for the
   * line grammar.
   */
  async getSnippets(fileNames?: string[]): Promise<MemorySnippet[]> {
    const names = fileNames ?? (await this.listFiles());
    const snippets: MemorySnippet[] = [];
    for (const name of names) {
      const content = await this.readFile(name);
      if (content !== undefined) {
        snippets.push(...parseMemoryFile(name, content));
      }
    }
    return snippets;
  }
}

/**
 * Parse one Markdown memory file into snippets.
 *
 * Rules:
 * - every line matching `Key: value` yields a snippet;
 * - `## Section` headings scope subsequent lines, producing `Section.key` keys;
 * - lines starting with `#` or `<!--` are comments/headings and are skipped;
 * - empty values never match, so template placeholders are ignored.
 */
function parseMemoryFile(file: string, content: string): MemorySnippet[] {
  const snippets: MemorySnippet[] = [];
  let section = '';
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('<!--')) continue;
    const sectionMatch = SECTION_PATTERN.exec(line);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      continue;
    }
    if (line.startsWith('#')) continue;
    const match = KEY_VALUE_PATTERN.exec(line);
    if (!match) continue;
    const key = match[1].trim();
    const value = match[2].trim();
    snippets.push({ file, key: section ? `${section}.${key}` : key, value });
  }
  return snippets;
}
