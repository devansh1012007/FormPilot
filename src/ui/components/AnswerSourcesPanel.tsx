/**
 * Section C - Answer sources: the five source toggles, answer key import
 * (file input -> SAVE_ANSWER_KEY) with the saved key list, and the memory
 * file multi-select used for the session.
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { sendMessage, listMemoryFileNames, type AnswerKeysReply, type SimpleReply } from '../lib/bridge';
import { usePanel } from '../state/SessionContext';
import type { AnswerKeySummary } from '../../shared/messaging';

const SOURCE_FIELDS: ReadonlyArray<{ key: 'answerKey' | 'memory' | 'vectorStore' | 'attachments' | 'generalKnowledge'; label: string }> = [
  { key: 'answerKey', label: 'Imported answer key' },
  { key: 'memory', label: 'User memory' },
  { key: 'vectorStore', label: 'Vector database' },
  { key: 'attachments', label: 'Uploaded files' },
  { key: 'generalKnowledge', label: 'General AI knowledge' },
];

/** Answer sources card. */
export function AnswerSourcesPanel() {
  const { state, dispatch, patchSettings } = usePanel();
  const settings = state.settings;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [memoryFiles, setMemoryFiles] = useState<string[]>([]);

  const refreshKeys = useCallback(async (): Promise<AnswerKeySummary[]> => {
    const reply = await sendMessage<AnswerKeysReply>({ type: 'GET_ANSWER_KEYS' });
    if (!reply.ok) return [];
    const keys = reply.keys ?? [];
    dispatch({ type: 'SET_ANSWER_KEYS', keys });
    return keys;
  }, [dispatch]);

  const refreshMemoryFiles = useCallback(async () => {
    setMemoryFiles(await listMemoryFileNames());
  }, []);

  useEffect(() => {
    void refreshKeys();
    void refreshMemoryFiles();
  }, [refreshKeys, refreshMemoryFiles]);

  const handleFileChosen = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;
      setImporting(true);
      setNotice(null);
      try {
        const text = await file.text();
        const reply = await sendMessage<SimpleReply>({
          type: 'SAVE_ANSWER_KEY',
          payload: { name: file.name, text, format: 'auto' },
        });
        if (reply.ok) {
          const keys = await refreshKeys();
          const summary = keys.find((key) => key.name === file.name);
          setNotice({
            ok: true,
            text: summary
              ? `Imported "${file.name}" with ${summary.entryCount} entries.`
              : `Imported "${file.name}".`,
          });
        } else {
          setNotice({ ok: false, text: reply.error ?? 'Failed to import answer key.' });
        }
      } finally {
        setImporting(false);
        if (fileInputRef.current) {
          fileInputRef.current.value = '';
        }
      }
    },
    [refreshKeys],
  );

  const handleDeleteKey = useCallback(
    async (name: string) => {
      await sendMessage({ type: 'DELETE_ANSWER_KEY', payload: { name } });
      await refreshKeys();
    },
    [refreshKeys],
  );

  const toggleMemoryFile = useCallback(
    (name: string) => {
      const current = settings.memoryFiles;
      const next = current.includes(name)
        ? current.filter((item) => item !== name)
        : [...current, name];
      patchSettings({ memoryFiles: next });
    },
    [patchSettings, settings.memoryFiles],
  );

  return (
    <section className="card">
      <h2 className="card-title">Answer sources</h2>
      <div className="check-group">
        {SOURCE_FIELDS.map(({ key, label }) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={settings.sources[key]}
              onChange={() =>
                patchSettings({ sources: { ...settings.sources, [key]: !settings.sources[key] } })
              }
            />
            {label}
          </label>
        ))}
      </div>

      <div className="card-section">
        <div className="row-between">
          <strong>Answer keys</strong>
          <span className="hint">{importing ? 'Importing...' : ''}</span>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.yaml,.yml,.csv,.md,.txt"
          disabled={importing}
          onChange={(event) => void handleFileChosen(event)}
        />
        {notice && <p className={`banner ${notice.ok ? 'banner-success' : 'banner-error'}`}>{notice.text}</p>}
        {state.answerKeys.length === 0 ? (
          <p className="empty-note">No saved answer keys yet.</p>
        ) : (
          <ul className="item-list">
            {state.answerKeys.map((key) => (
              <li key={key.name}>
                <span className="item-main">
                  {key.name}
                  <span className="item-sub">
                    {key.entryCount} entries / {key.format}
                  </span>
                </span>
                <button type="button" className="btn btn-small" onClick={() => void handleDeleteKey(key.name)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card-section">
        <strong>Memory files for this session</strong>
        {memoryFiles.length === 0 ? (
          <p className="empty-note">No memory files yet. Create one below.</p>
        ) : (
          <div className="check-group">
            {memoryFiles.map((name) => (
              <label key={name}>
                <input
                  type="checkbox"
                  checked={settings.memoryFiles.includes(name)}
                  onChange={() => toggleMemoryFile(name)}
                />
                {name}
              </label>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
