/**
 * Memory file editor: list the 'memory/' files persisted in chrome.storage,
 * load one into a textarea, edit and save it, create new files and delete
 * existing ones. All storage access goes through the bridge.
 */
import { useCallback, useEffect, useState } from 'react';
import {
  deleteMemoryFile,
  listMemoryFileNames,
  readMemoryFile,
  writeMemoryFile,
} from '../lib/bridge';

/** Memory file editor card. */
export function MemoryFilesPanel() {
  const [files, setFiles] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [newName, setNewName] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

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
    await writeMemoryFile(selected, content);
    await refreshFiles();
    setStatus({ ok: true, text: `Saved ${selected}.` });
  }, [content, refreshFiles, selected]);

  const createFile = useCallback(async () => {
    const name = newName.trim();
    if (!name) return;
    await writeMemoryFile(name, '');
    setNewName('');
    await refreshFiles();
    setSelected(name);
    setContent('');
    setStatus({ ok: true, text: `Created ${name}.` });
  }, [newName, refreshFiles]);

  const removeFile = useCallback(
    async (name: string) => {
      await deleteMemoryFile(name);
      const names = await refreshFiles();
      if (selected === name) {
        setSelected(null);
        setContent('');
      }
      setStatus({
        ok: true,
        text: names.length > 0 ? `Deleted ${name}.` : `Deleted ${name}. No memory files left.`,
      });
    },
    [refreshFiles, selected],
  );

  return (
    <section className="card">
      <h2 className="card-title">Memory files</h2>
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
            placeholder="# Memory notes&#10;&#10;- key: value"
            onChange={(event) => setContent(event.target.value)}
          />
        </div>
      )}
      {status && <p className={`banner ${status.ok ? 'banner-success' : 'banner-error'}`}>{status.text}</p>}
    </section>
  );
}
