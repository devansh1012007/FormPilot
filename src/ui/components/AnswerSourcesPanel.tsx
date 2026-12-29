/**
 * Section C - Answer sources: the five source toggles, answer key import,
 * and the per-session memory file multi-select.
 */
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  listMemoryFileNames,
  MEMORY_FILES_CHANGED_EVENT,
  sendMessage,
  type AnswerKeysReply,
  type SimpleReply,
} from '../lib/bridge';
import { usePanel } from '../state/SessionContext';
import type { AnswerKeySummary } from '../../shared/messaging';
import { isLikelyMemoryProfileFile } from '../lib/import-guards';

const SOURCE_FIELDS: ReadonlyArray<{
  key: 'answerKey' | 'memory' | 'vectorStore' | 'attachments' | 'generalKnowledge';
  label: string;
}> = [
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

  useEffect(() => {
    const handleMemoryFilesChanged = () => {
      void refreshMemoryFiles();
    };
    window.addEventListener(MEMORY_FILES_CHANGED_EVENT, handleMemoryFilesChanged);
    return () => window.removeEventListener(MEMORY_FILES_CHANGED_EVENT, handleMemoryFilesChanged);
  }, [refreshMemoryFiles]);

  const handleFileChosen = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;

    setImporting(true);
    setNotice(null);
    try {
      const text = await file.text();
      if (isLikelyMemoryProfileFile(file.name, text)) {
        setNotice({
          ok: false,
          text: 'This looks like a candidate profile or personal-memory file. Import it under Memory files instead. Answer keys must contain question-and-answer pairs.',
        });
        return;
      }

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
            ? 'Imported "' + file.name + '" with ' + summary.entryCount + ' question/answer entries.'
            : 'Imported "' + file.name + '".',
        });
      } else {
        setNotice({ ok: false, text: reply.error ?? 'Could not parse this answer key. Use question-and-answer pairs.' });
      }
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setImporting(false);
    }
  }, [refreshKeys]);

  const handleDeleteKey = useCallback(async (name: string) => {
    await sendMessage({ type: 'DELETE_ANSWER_KEY', payload: { name } });
    await refreshKeys();
  }, [refreshKeys]);

  const toggleMemoryFile = useCallback((name: string) => {
    const current = settings.memoryFiles;
    const next = current.includes(name)
      ? current.filter((item) => item !== name)
      : [...current, name];
    patchSettings({ memoryFiles: next });
  }, [patchSettings, settings.memoryFiles]);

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
          <strong>Answer keys (question/answer data only)</strong>
          <span className="hint">{importing ? 'Importing...' : ''}</span>
        </div>
        <p className="hint">Use Memory files for resumes, candidate profiles, contact details and personal facts. Markdown Q&A answer keys are still supported here.</p>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,.yaml,.yml,.csv,.md,.markdown,.txt"
          disabled={importing}
          onChange={(event) => void handleFileChosen(event)}
        />
        {notice && <p className={'banner ' + (notice.ok ? 'banner-success' : 'banner-error')}>{notice.text}</p>}
        {state.answerKeys.length === 0 ? (
          <p className="empty-note">No saved answer keys yet.</p>
        ) : (
          <ul className="item-list">
            {state.answerKeys.map((key) => (
              <li key={key.name}>
                <span className="item-main">
                  {key.name}
                  <span className="item-sub">{key.entryCount} entries / {key.format}</span>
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
          <p className="empty-note">No memory files yet. Import or create one under Memory files.</p>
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
