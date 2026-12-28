/**
 * Local resume vault and job-application mode controls.
 * Original files and extracted text remain in chrome.storage.local.
 */
import { useCallback, useEffect, useState } from 'react';
import type { ResumeProfile } from '../../shared/types';
import { generateId } from '../../shared/utils';
import { parseDocument } from '../../knowledge/document-parser';
import { panelStorage } from '../lib/bridge';
import { usePanel } from '../state/SessionContext';

const PREFIX = 'resumeProfiles/';
const MAX_FILE_BYTES = 8 * 1024 * 1024;

function toDataUrl(bytes: ArrayBuffer, mimeType: string): string {
  const data = new Uint8Array(bytes);
  let binary = '';
  for (let offset = 0; offset < data.length; offset += 0x8000) {
    binary += String.fromCharCode(...data.subarray(offset, Math.min(offset + 0x8000, data.length)));
  }
  return 'data:' + (mimeType || 'application/octet-stream') + ';base64,' + btoa(binary);
}

function roleFromFilename(fileName: string): string {
  return fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
}

export function ResumeProfilesPanel() {
  const { state, patchSettings } = usePanel();
  const [profiles, setProfiles] = useState<ResumeProfile[]>([]);
  const [targetRole, setTargetRole] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const keys = (await panelStorage.keys(PREFIX)).sort();
    const items: ResumeProfile[] = [];
    for (const key of keys) {
      const profile = await panelStorage.get<ResumeProfile>(key);
      if (profile?.id) items.push(profile);
    }
    setProfiles(items);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const importFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    setBusy(true);
    setNotice(null);
    let imported = 0;
    const errors: string[] = [];
    try {
      for (const file of files) {
        if (file.size > MAX_FILE_BYTES) {
          errors.push(file.name + ': file exceeds 8 MB');
          continue;
        }
        const bytes = await file.arrayBuffer();
        const parsed = await parseDocument(file.name, bytes, file.type);
        if (!parsed.text.trim()) {
          errors.push(file.name + ': no readable text was extracted');
          continue;
        }
        const role = targetRole.trim() || roleFromFilename(file.name);
        const now = Date.now();
        const profile: ResumeProfile = {
          id: generateId('resume'),
          name: role || file.name,
          targetRole: role,
          fileName: file.name,
          mimeType: file.type || 'application/octet-stream',
          dataUrl: toDataUrl(bytes, file.type || 'application/octet-stream'),
          text: parsed.text.slice(0, 40000),
          createdAt: now,
          updatedAt: now,
        };
        await panelStorage.set(PREFIX + profile.id, profile);
        imported += 1;
      }
      await refresh();
      setNotice({
        ok: errors.length === 0,
        text: imported + ' resume profile(s) imported.' + (errors.length ? ' ' + errors.join('; ') : ''),
      });
    } catch (error) {
      setNotice({ ok: false, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
    }
  }, [refresh, targetRole]);

  const remove = useCallback(async (profile: ResumeProfile) => {
    await panelStorage.remove(PREFIX + profile.id);
    await refresh();
    setNotice({ ok: true, text: 'Deleted ' + profile.name + '.' });
  }, [refresh]);

  const jobSettings = state.settings.jobApplication ?? {
    enabled: false, autoSelectResume: true, requireManualReview: true,
  };

  return (
    <section className="card">
      <h2 className="card-title">Job applications and resumes</h2>
      <label className="field-row">
        <input
          type="checkbox"
          checked={jobSettings.enabled}
          onChange={(event) => patchSettings({
            jobApplication: {
              enabled: event.target.checked,
              autoSelectResume: jobSettings.autoSelectResume,
              requireManualReview: true,
            },
          })}
        />
        <span>Enable resume-aware job application mode</span>
      </label>
      <p className="empty-note">
        Import one resume per target role. FormPilot reads job requirements, selects the closest profile,
        grounds answers in its text, and attaches the original document to Resume/CV upload fields.
      </p>
      <p className="empty-note">
        Privacy: files stay in local browser storage. When job mode uses a cloud model, extracted resume
        text and visible job-page context are sent to that configured provider for matching and answers.
      </p>
      <div className="stack card-section">
        <label className="field-row grow">
          <span className="q-label">Target role for the next upload</span>
          <input
            value={targetRole}
            onChange={(event) => setTargetRole(event.target.value)}
            placeholder="e.g. Backend Engineer"
          />
        </label>
        <label className="field-row grow">
          <span className="q-label">Import resumes (PDF, DOCX, TXT or Markdown, max 8 MB each)</span>
          <input
            type="file"
            accept=".pdf,.docx,.txt,.md,.markdown"
            multiple
            disabled={busy}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = '';
              void importFiles(files);
            }}
          />
        </label>
      </div>
      <div className="card-section">
        <strong>Saved profiles ({profiles.length})</strong>
        {profiles.length === 0 ? (
          <p className="empty-note">No resumes imported yet.</p>
        ) : (
          <ul className="item-list">
            {profiles.map((profile) => (
              <li key={profile.id}>
                <span className="item-main">
                  {profile.name}
                  <span className="item-sub">{profile.fileName} / {profile.targetRole}</span>
                </span>
                <button type="button" className="btn btn-small btn-danger" onClick={() => void remove(profile)}>
                  Delete
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {state.progress?.selectedResumeProfile && (
        <div className="banner banner-success">
          <strong>Selected: {state.progress.selectedResumeProfile.name}</strong>
          <p>{Math.round(state.progress.selectedResumeProfile.confidence * 100)}% selection confidence. {state.progress.selectedResumeProfile.rationale}</p>
        </div>
      )}
      {notice && <p className={'banner ' + (notice.ok ? 'banner-success' : 'banner-error')}>{notice.text}</p>}
      {busy && <p className="empty-note">Importing and extracting resume text…</p>}
    </section>
  );
}
