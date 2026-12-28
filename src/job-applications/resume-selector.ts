/**
 * Resume selection is constrained to profiles explicitly uploaded by the user.
 * The model may choose among them but may never invent a candidate.
 */
import type { LLMProvider, PageContext, ResumeProfile } from '../shared/types';

export interface ResumeSelection {
  profile: ResumeProfile;
  confidence: number;
  rationale: string;
  method: 'model' | 'heuristic';
}

const STOP_WORDS = new Set([
  'the','and','for','with','from','this','that','you','your','our','their','are','is','to',
  'of','in','on','at','a','an','as','by','or','be','will','must','have','has','we','they',
  'years','year','work','role','job','team','skills','experience','required','preferred',
]);

function tokens(value: string): Set<string> {
  return new Set(value.toLowerCase().match(/[a-z0-9+#.]{2,}/g)?.filter((word) => !STOP_WORDS.has(word)) ?? []);
}
function clamp01(value: number): number {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}
function parseJson(raw: string): Record<string, unknown> | null {
  const fence = String.fromCharCode(96).repeat(3);
  const cleaned = raw.trim()
    .replace(new RegExp('^' + fence + '(?:json)?\\s*', 'i'), '')
    .replace(new RegExp(fence + '\\s*$'), '').trim();
  try {
    const parsed: unknown = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      const parsed: unknown = JSON.parse(cleaned.slice(start, end + 1));
      return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : null;
    } catch { return null; }
  }
}
function heuristicSelection(context: PageContext, profiles: ResumeProfile[]): ResumeSelection {
  const pageTokens = tokens(context.title + ' ' + context.description + ' ' + context.visibleText);
  const ranked = profiles.map((profile) => {
    const roleTokens = tokens(profile.targetRole + ' ' + profile.name);
    const resumeTokens = tokens(profile.text.slice(0, 18000));
    let overlap = 0;
    let roleOverlap = 0;
    for (const token of pageTokens) {
      if (resumeTokens.has(token)) overlap += 1;
      if (roleTokens.has(token)) roleOverlap += 1;
    }
    return { profile, overlap, roleOverlap, score: overlap + roleOverlap * 3 };
  }).sort((a, b) => b.score - a.score || a.profile.name.localeCompare(b.profile.name));
  const best = ranked[0];
  const runnerUp = ranked[1];
  return {
    profile: best.profile,
    confidence: best.score === 0 ? 0.2 : clamp01(
      0.35 + Math.min(0.45, best.score / Math.max(18, pageTokens.size * 0.35)) +
      (best.score > (runnerUp?.score ?? 0) ? 0.12 : 0),
    ),
    rationale: best.score === 0
      ? 'No strong keyword overlap was found; selected the first available profile as a low-confidence fallback.'
      : 'Matched ' + best.overlap + ' job-page terms and ' + best.roleOverlap + ' target-role terms.',
    method: 'heuristic',
  };
}
export async function selectResumeProfile(
  context: PageContext,
  profiles: ResumeProfile[],
  provider?: LLMProvider,
): Promise<ResumeSelection | undefined> {
  if (profiles.length === 0) return undefined;
  if (provider?.capabilities.text) {
    try {
      const result = await provider.chat({
        temperature: 0, maxTokens: 700, json: true,
        messages: [
          {
            role: 'system',
            content: 'Select the best user-provided resume for this job. Compare actual job requirements to the supplied profiles. Return exactly one supplied profile id. Do not invent facts or claim qualifications not in the resume. If the match is weak, use low confidence. Return JSON only: {"profileId":"...","confidence":0.0,"rationale":"..."}',
          },
          {
            role: 'user',
            content: JSON.stringify({
              pageTitle: context.title,
              pageDescription: context.description,
              jobPageExcerpt: context.visibleText.slice(0, 8500),
              candidates: profiles.map((profile) => ({
                id: profile.id,
                name: profile.name,
                targetRole: profile.targetRole,
                resumeExcerpt: profile.text.slice(0, 4200),
              })),
            }),
          },
        ],
      });
      const data = parseJson(result.text);
      const profileId = typeof data?.profileId === 'string' ? data.profileId : '';
      const profile = profiles.find((candidate) => candidate.id === profileId);
      if (profile) {
        return {
          profile,
          confidence: clamp01(Number(data?.confidence ?? 0.5)),
          rationale: typeof data?.rationale === 'string' ? data.rationale.slice(0, 500) : 'Selected by configured model.',
          method: 'model',
        };
      }
    } catch {
      // Use a deterministic local fallback if the provider is offline or unavailable.
    }
  }
  return heuristicSelection(context, profiles);
}

export function requiresApplicantConfirmation(question: string): boolean {
  return /work authori[sz]ation|authori[sz]ed to work|visa|immigration|sponsor(?:ship)?|salary|compensation|desired pay|notice period|availability date|relocat|citizen(?:ship)?|criminal|conviction|background check|disability|veteran|gender|race|ethnicity|sexual orientation|self.identif|legally entitled|consent|agree to (?:the )?(?:terms|background)|security clearance/i.test(question);
}
export function isResumeUploadQuestion(question: string): boolean {
  return /resume|curriculum vitae|\bcv\b/i.test(question);
}
