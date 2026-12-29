/**
 * Memory file editor and Markdown importer. Files are persisted under the
 * 'memory/' namespace in chrome.storage.local.
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  deleteMemoryFile,
  listMemoryFileNames,
  readMemoryFile,
  writeMemoryFile,
  MEMORY_FILES_CHANGED_EVENT,
} from '../lib/bridge';
import { normalizeMemoryFileName } from '../lib/import-guards';

/** Memory file editor card. */
export function MemoryFilesPanel() {
  const [files, setFiles] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [newName, setNewName] = useState('');
  const [importing, setImporting] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);

  const refreshFiles = useCallback(async () => {
    const names = await listMemoryFileNames();
    setFiles(names);
    return names;
  }, []);

  useEffect(() => {
    void refreshFiles();
  }, [refreshFiles]);

  const openFile = useCallback(async (name: string) => {
    setSelected(name);
    setStatus(null);
    const text = await readMemoryFile(name);
    setContent(text ?? '');
  }, []);

  const saveCurrent = useCallback(async () => {
    if (!selected) return;
    try {
      await writeMemoryFile(selected, content);
      await refreshFiles();
      window.dispatchEvent(new Event(MEMORY_FILES_CHANGED_EVENT));
      setStatus({ ok: true, text: 'Saved ' + selected + '.' });
    } catch (error) {
      setStatus({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  }, [content, refreshFiles, selected]);

  const createFile = useCallback(async () => {
    const name = newName.trim();
    if (!name) {
      setStatus({ ok: false, text: 'Enter a file name first.' });
      return;
    }
    if (!/\.(?:md|markdown)$/i.test(name) || /[\\/]/.test(name)) {
      setStatus({ ok: false, text: 'Use a simple .md or .markdown file name.' });
      return;
    }
    if (files.includes(name)) {
      setStatus({ ok: false, text: name + ' already exists. Edit the existing file instead.' });
      return;
    }
    try {
      await writeMemoryFile(name, '');
      setNewName('');
      await refreshFiles();
      setSelected(name);
      setContent('');
      window.dispatchEvent(new Event(MEMORY_FILES_CHANGED_EVENT));
      setStatus({ ok: true, text: 'Created ' + name + '.' });
    } catch (error) {
      setStatus({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  }, [files, newName, refreshFiles]);

  const importFiles = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const chosenFiles = Array.from(input.files ?? []);
    input.value = '';
    if (chosenFiles.length === 0) return;

    setImporting(true);
    setStatus(null);
    const imported: string[] = [];
    const skipped: string[] = [];
    const errors: string[] = [];

    try {
      const existing = new Set(await refreshFiles());
      for (const file of chosenFiles) {
        const name = normalizeMemoryFileName(file.name);
        if (!name) {
          errors.push(file.name + ': only .md and .markdown files are supported');
          continue;
        }

        if (existing.has(name) && !window.confirm('"' + name + '" already exists. Replace it?')) {
          skipped.push(name);
          continue;
        }

        try {
          const markdown = await file.text();
          if (!markdown.trim()) {
            errors.push(file.name + ': file is empty');
            continue;
          }
          await writeMemoryFile(name, markdown);
          existing.add(name);
          imported.push(name);
        } catch (error) {
          errors.push(file.name + ': ' + (error instanceof Error ? error.message : String(error)));
        }
      }

      const names = await refreshFiles();
      if (imported.length > 0) {
        window.dispatchEvent(new Event(MEMORY_FILES_CHANGED_EVENT));
        if (imported.length === 1) {
          setSelected(imported[0] ?? null);
          setContent((await readMemoryFile(imported[0] ?? '')) ?? '');
        } else if (selected && !names.includes(selected)) {
          setSelected(null);
          setContent('');
        }
      }

      const parts: string[] = [];
      if (imported.length) parts.push(imported.length + ' Markdown file(s) imported.');
      if (skipped.length) parts.push('Skipped existing files: ' + skipped.join(', ') + '.');
      if (errors.length) parts.push('Errors: ' + errors.join('; ') + '.');
      setStatus({
        ok: errors.length === 0,
        text: parts.join(' ') || 'No files were imported.',
      });
    } catch (error) {
      setStatus({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setImporting(false);
    }
  }, [refreshFiles, selected]);

  const removeFile = useCallback(async (name: string) => {
    try {
      await deleteMemoryFile(name);
      const names = await refreshFiles();
      if (selected === name) {
        setSelected(null);
        setContent('');
      }
      window.dispatchEvent(new Event(MEMORY_FILES_CHANGED_EVENT));
      setStatus({
        ok: true,
        text: names.length > 0 ? 'Deleted ' + name + '.' : 'Deleted ' + name + '. No memory files left.',
      });
    } catch (error) {
      setStatus({ ok: false, text: error instanceof Error ? error.message : String(error) });
    }
  }, [refreshFiles, selected]);

  return (
    <section className="card">
      <h2 className="card-title">Memory files</h2>
      <p className="empty-note">
        Import Markdown profiles and personal facts here. These files are stored locally and can be selected under Answer sources.
      </p>
      <div className="card-section stack">
        <label className="field-row grow">
          <span className="q-label">Import Markdown files (.md, .markdown)</span>
          <input
            ref={importInputRef}
            type="file"
            accept=".md,.markdown,text/markdown"
            multiple
            disabled={importing}
            onChange={(event) => void importFiles(event)}
          />
        </label>
        {importing && <span className="hint">Importing Markdown files...</span>}
      </div>

      {files.length === 0 ? (
        <p className="empty-note">No memory files stored yet.</p>
      ) : (
        <ul className="item-list">
          {files.map((name) => (
            <li key={name}>
              <span className="item-main">{name}</span>
              <button
                type="button"
                className="btn btn-small"
                aria-current={selected === name}
                onClick={() => void openFile(name)}
              >
                {selected === name ? 'Editing' : 'Edit'}
              </button>
              <button type="button" className="btn btn-small btn-danger" onClick={() => void removeFile(name)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="card-section">
        <div className="q-correction">
          <input
            type="text"
            placeholder="new-file.md"
            value={newName}
            onChange={(event) => setNewName(event.target.value)}
          />
          <button type="button" className="btn btn-small" onClick={() => void createFile()}>
            New
          </button>
        </div>
      </div>

      {selected !== null && (
        <div className="card-section stack">
          <div className="row-between">
            <strong>{selected}</strong>
            <button type="button" className="btn btn-small btn-primary" onClick={() => void saveCurrent()}>
              Save
            </button>
          </div>
          <textarea
            rows={8}
            value={content}
            placeholder="# Memory notes\n\nName: Example Person"
            onChange={(event) => setContent(event.target.value)}
          />
        </div>
      )}
      {status && <p className={'banner ' + (status.ok ? 'banner-success' : 'banner-error')}>{status.text}</p>}
    </section>
  );
}
