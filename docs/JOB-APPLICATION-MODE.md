# Job application mode

FormPilot can use a local resume vault to assist with job applications and can continue to support ordinary web forms.

## 1. Configure the resume vault

1. Open the FormPilot side panel from the Brave toolbar.
2. Enable **Resume-aware job application mode**.
3. For each resume, enter its target role (for example Backend Engineer, AI Engineer, Full-stack Engineer or DevOps Engineer) and import the corresponding PDF, DOCX, TXT or Markdown file.
4. Import up to the browser's available extension storage capacity. Individual files are limited to 8 MB.
5. Configure an inference provider. OpenRouter is available as a dedicated provider; it uses `https://openrouter.ai/api/v1` and OpenRouter model IDs such as `openai/gpt-4o-mini`.

The original file and extracted text are stored in `chrome.storage.local`. Profiles are selected per application using the visible job title, description and requirements. The configured model makes the selection when available; a deterministic keyword matcher is the fallback. Check the selected profile and its confidence in the side panel before proceeding.

## 2. Complete an application

1. Open the job application page in Brave and sign in yourself if the site requires it.
2. Open FormPilot, check that job mode is enabled, and start the form session.
3. FormPilot selects a resume profile, fills supported fields using the resume and other enabled knowledge sources, and attaches the original resume to native Resume/CV upload controls.
4. It can automatically navigate intermediate in-page sections when the active adapter exposes a Next/Continue control.
5. Review all answers, complete fields explicitly flagged for your attention, and submit the application yourself.

Job application sessions force manual final submission even when the general form configuration allows automatic submission. Manual submission does not disable navigation through intermediate form sections.

## 3. Applicant-controlled answers

FormPilot must not guess or fabricate personal facts. Work authorization, visa/sponsorship, salary/compensation, legal declarations, background checks, demographic self-identification, security clearance and similarly consequential questions are left unanswered for you to review. Unknown facts must not be inferred from a role-specific resume.

If a required field is unresolved, the current session may stop at that field so you can answer it before continuing.

## 4. CAPTCHA, login and verification notifications

When the extension detects a CAPTCHA, likely login gate or email/OTP verification step, it raises a Brave notification, marks the extension icon with an alert badge and surfaces the event in the side panel. Complete the step yourself in the page. Detection is heuristic, so an unfamiliar challenge or an unusual login flow may not be recognized. FormPilot does not solve CAPTCHA, bypass login, automate OTP, or evade access controls.

## 5. OpenRouter configuration

In **AI provider**, choose **OpenRouter**, enter your API key, and enter a model ID such as `openai/gpt-4o-mini`. The base endpoint is fixed to `https://openrouter.ai/api/v1`; no custom base URL is required. Use **Test connection**, then save the configuration and select it as the active provider.

## 6. Privacy and data handling

- The original resume files and extracted text are stored in local extension storage.
- For model-based selection, the extracted candidate resumes and visible job-page context are sent to the configured inference provider. During answering, the selected resume text is included in the model context.
- For a resume upload field, the original file is provided to the form page's file input. The file payload is not retained in answer history or session progress.
- FormPilot has no FormPilot-owned resume processing backend.
- If you select a cloud provider such as OpenRouter, the data is processed by that provider under its policies. Use a local provider if you do not want resume text sent to an external AI service.

## 7. Compatibility boundaries

The extension reuses its platform adapters and generic native-control adapter. Common multi-section forms and native upload controls are supported where the adapter exposes their controls. ATS products often use custom React widgets, cross-origin embedded forms, hosted upload widgets, or full-page navigation transitions. Those flows may require dedicated adapters and are not guaranteed by the generic adapter. CAPTCHA and anti-bot protections remain a manual handoff. Always inspect the completed form before submitting.
