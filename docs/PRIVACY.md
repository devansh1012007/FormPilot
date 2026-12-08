# FormPilot Privacy Policy

FormPilot is local-first: your form answers, memory and documents stay on your device.

## Storage

- All persistent data is stored with `chrome.storage.local` on your machine (the manifest grants the `storage` and `unlimitedStorage` permissions for this). Nothing is synced to any FormPilot server - there is no FormPilot server.
- The storage layout mirrors the product's knowledge model:

```text
memory/          Markdown memory files you create and edit
answer_keys/     answer key files you import
attachments/     documents you upload (PDF, DOCX, TXT, MD, CSV, JSON, YAML, XLSX)
vector_store/    local chunk index used for retrieval
settings/        provider configurations and preferences
logs/            session logs (secrets redacted)
```

- Session snapshots (detection results, normalized questions, chosen answers) exist only for the duration of a session plus your review; nothing is written back to memory unless you explicitly save it.

## What is stored

- **Memory files:** Markdown documents you write in the side panel editor (or import) that describe facts you want FormPilot to reuse.
- **Answer keys:** the parsed content of answer key files you import.
- **Provider configurations:** provider type, endpoint, model and API key. These are stored locally and are never transmitted anywhere except in direct calls to the provider you configured.
- **Session logs:** structured event logs for diagnosing failures (see [SECURITY.md](./SECURITY.md) for redaction).

## What leaves your device

- **No telemetry.** FormPilot contains no analytics, no crash reporting, no usage tracking, no network beacons.
- The only outbound network traffic is: (a) requests to the AI provider endpoint you explicitly configured, carrying only the prompt context FormPilot builds for your questions, and (b) requests the page itself makes. FormPilot adds no other calls.
- If you use only the Non-AI execution mode with local files, no form content leaves your device at all.
- If you configure a local inference server (Ollama, LM Studio, llama.cpp, vLLM), AI answers are computed on your machine.

## Data minimization

- FormPilot reads the DOM of pages where you run a session, in the tab you pointed it at. Content scripts are declared for all frames of the active session only; FormPilot does not scan pages in the background.
- Memory and answer key files participate in a session only when you select them for that session.
- Secrets (API keys, tokens) are redacted before anything is written to a log.

## Deletion

Removing FormPilot from Chrome removes `chrome.storage.local` data along with it. Individual items (a memory file, an answer key, a provider config) can be deleted at any time from the side panel.

## Contact

Privacy questions can be raised through GitHub issues at https://github.com/devansh1012007/FormPilot/issues.
