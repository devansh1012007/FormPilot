# Security Policy

## Reporting a vulnerability

Please report security vulnerabilities privately. Open a GitHub security advisory at https://github.com/devansh1012007/FormPilot/security/advisories (preferred), or contact the maintainer through the repository. Do not open a public issue for security problems. Include reproduction steps and the FormPilot version. We aim to acknowledge reports promptly and credit reporters in release notes.

## Scope

FormPilot is a browser extension that reads the DOM of pages where the user runs a session, stores user data in `chrome.storage.local`, and calls user-configured AI provider endpoints. Security-relevant surface:

- Content script injection (`<all_urls>` host permissions with `all_frames: true`) - required for universal form detection, but every report about script injection or DOM handling is in scope.
- Storage of provider API keys.
- Parsing of user-supplied answer keys and attachments (PDF, DOCX, XLSX, CSV, JSON, YAML, Markdown).
- Interaction with third-party AI endpoints.

## API key handling

- Keys are stored only in `chrome.storage.local` on the user's device and transmitted only in direct calls to the endpoint the key belongs to.
- Keys are never included in logs, exports, session snapshots or analytics (there are no analytics - see [PRIVACY.md](./PRIVACY.md)).
- Users should scope keys to the minimum permissions the provider offers and rotate any key pasted into a bug report.

## Log redaction

All logging goes through `src/shared/logging.ts`. Values of keys matching `api-key`, `authorization`, `token`, `secret`, `password`, `credential` or `cookie` (case-insensitive) are replaced with `[REDACTED]`, as are token-shaped strings (`sk-...`, `ghp_...`, `Bearer ...`) anywhere in a logged structure. Redaction is depth-limited and fails closed to `[REDACTED]`.

## No CAPTCHA / access-control bypass

FormPilot will not bypass, defeat or automate around CAPTCHAs, bot detection, authentication walls, paywalls or any other access-control mechanism - this is a product rule, not a limitation we plan to remove. Features that would require such a bypass are out of scope and pull requests implementing one will be rejected.

## Parser safety

Attachment and answer-key parsers (PDF via pdf.js, DOCX via mammoth, spreadsheets via SheetJS, CSV via PapaParse, YAML via the yaml package) run on user-supplied local files, not on remote content. Report any parser crash, hang or unhandled exception through the vulnerability channel above.
