/**
 * The platform-independent answer matching ladder.
 *
 * Everything in this module operates on plain normalized data: it compares
 * question texts / option labels against answer-key entries, memory snippet
 * keys and free-form answer texts. The ladder order is:
 * exact (1) > normalized equality (0.95) > fuzzy via Fuse.js plus word
 * similarity (0.6..0.94) > text containment (0.7). Across candidates the
 * best (highest scoring) match wins, so an exact match always beats a fuzzy
 * one regardless of entry order.
 */
import Fuse from 'fuse.js';
import type { AnswerDataset, AnswerKeyEntry, FormOption, MemorySnippet, NormalizedQuestion } from '../shared/types';
import { normalizeText, similarity } from '../shared/utils';

/** Outcome of running the matching ladder for one question. */
export interface QuestionEntryMatch {
  entry: AnswerKeyEntry | null;
  matchType: 'exact' | 'normalized' | 'fuzzy' | 'none';
  score: number;
}

/** Internal ladder result against a single candidate text. */
interface LadderResult {
  matchType: 'exact' | 'normalized' | 'fuzzy' | 'none';
  score: number;
}

/**
 * Built-in synonym aliases used for option-label matching. Keys are canonical
 * labels; values are aliases. Matching is applied bidirectionally and on
 * normalized text (see {@link matchOptionLabels}).
 */
export const SYNONYMS: Record<string, string[]> = {
  yes: ['y', 'yep', 'yeah', 'true', 'agree', 'ok', 'okay'],
  no: ['n', 'nope', 'false', 'disagree'],
  'strongly agree': ['completely agree', 'totally agree', 'agree strongly', 'very much agree'],
  'strongly disagree': ['completely disagree', 'totally disagree', 'disagree strongly'],
  agree: ['somewhat agree', 'tend to agree', 'slightly agree'],
  disagree: ['somewhat disagree', 'tend to disagree', 'slightly disagree'],
  neutral: ['neither agree nor disagree', 'no opinion', 'neither'],
  'united states': ['usa', 'us', 'u.s.', 'u.s.a.', 'united states of america', 'america'],
  'united kingdom': ['uk', 'britain', 'great britain', 'england'],
  'n/a': ['not applicable', 'none', 'na'],
  email: ['e-mail', 'email address', 'mail'],
  'phone number': ['phone', 'telephone', 'mobile', 'mobile number', 'cell', 'cell number'],
  'full name': ['name', 'your name', 'fullname'],
  'zip code': ['zip', 'postal code', 'postcode'],
  website: ['url', 'web site', 'web page', 'homepage'],
  company: ['organization', 'organisation', 'employer', 'company name'],
  'job title': ['position', 'role', 'title'],
  "bachelor's degree": ['bachelors degree', 'bs', 'ba', 'bachelor'],
  "master's degree": ['masters degree', 'ms', 'ma', 'msc', 'master'],
  doctorate: ['phd', 'ph.d.', 'doctoral', 'doctorate degree'],
  'high school': ['highschool', 'secondary school'],
};

/** Normalized term -> synonym group index (built once at module load). */
const SYNONYM_GROUPS: Map<string, number> = (() => {
  const groups = new Map<string, number>();
  let index = 0;
  for (const [canonical, aliases] of Object.entries(SYNONYMS)) {
    for (const term of [canonical, ...aliases]) {
      const normalized = normalizeText(term);
      if (normalized && !groups.has(normalized)) groups.set(normalized, index);
    }
    index += 1;
  }
  return groups;
})();

/** True when both texts belong to the same synonym group (normalized). */
function sameSynonymGroup(a: string, b: string): boolean {
  const groupA = SYNONYM_GROUPS.get(normalizeText(a));
  const groupB = SYNONYM_GROUPS.get(normalizeText(b));
  return groupA !== undefined && groupA === groupB;
}

/** Collect alias texts from question metadata (aliases: string[] | alias: string). */
function getQuestionAliases(question: NormalizedQuestion): string[] {
  const meta = question.metadata;
  if (!meta) return [];
  const out: string[] = [];
  const aliases = meta['aliases'];
  if (Array.isArray(aliases)) {
    for (const alias of aliases) if (typeof alias === 'string' && alias.trim()) out.push(alias);
  }
  const alias = meta['alias'];
  if (typeof alias === 'string' && alias.trim()) out.push(alias);
  return out;
}

/** Escape a string for embedding inside a regular expression. */
function escapeRegExp(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * True when one normalized text fully contains the other as whole words.
 * Contained texts shorter than 4 characters are ignored to avoid trivial
 * matches such as single letters.
 */
function containsNormalized(a: string, b: string): boolean {
  if (!a || !b) return false;
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length <= b.length ? b : a;
  if (shorter === longer) return false;
  if (shorter.length < 4) return false;
  const pattern = new RegExp(`(?:^|\\s)${escapeRegExp(shorter)}(?:\\s|$)`);
  return pattern.test(longer);
}

/** Map a word similarity (>= 0.75) into a fuzzy ladder score of 0.6..0.94. */
function fuzzyScoreFromSimilarity(sim: number): number {
  return Math.min(0.94, Math.max(0.6, 0.6 + (sim - 0.75) * 1.36));
}

/**
 * Run the matching ladder of one query (question title plus aliases) against
 * one candidate target text.
 */
function runLadder(
  queries: string[],
  normalizedQueries: string[],
  targetRaw: string,
  targetNormalized: string,
  fuzzyAllowed: boolean,
): LadderResult {
  for (const query of queries) {
    if (query === targetRaw) return { matchType: 'exact', score: 1 };
  }
  for (const normalized of normalizedQueries) {
    if (normalized && normalized === targetNormalized) return { matchType: 'normalized', score: 0.95 };
  }
  let score = 0;
  let matchType: LadderResult['matchType'] = 'none';
  if (fuzzyAllowed) {
    let bestSimilarity = 0;
    for (const query of queries) bestSimilarity = Math.max(bestSimilarity, similarity(query, targetRaw));
    if (bestSimilarity >= 0.75) {
      score = fuzzyScoreFromSimilarity(bestSimilarity);
      matchType = 'fuzzy';
    }
  }
  if (score < 0.7) {
    for (const normalized of normalizedQueries) {
      if (normalized && containsNormalized(normalized, targetNormalized)) {
        score = 0.7;
        matchType = 'fuzzy';
        break;
      }
    }
  }
  return { matchType, score };
}

/** Build a Fuse instance over answer-key entries for the fuzzy tier. */
function buildEntryFuse(entries: AnswerKeyEntry[]): Fuse<AnswerKeyEntry> {
  return new Fuse(entries, {
    keys: ['questionText', 'normalizedQuestionText'],
    threshold: 0.35,
    includeScore: true,
    ignoreLocation: true,
    minMatchCharLength: 3,
  });
}

/** Build a Fuse instance over memory snippets for the fuzzy tier. */
function buildSnippetFuse(snippets: MemorySnippet[]): Fuse<MemorySnippet> {
  return new Fuse(snippets, {
    keys: ['key'],
    threshold: 0.35,
    includeScore: true,
    ignoreLocation: true,
    minMatchCharLength: 3,
  });
}

/**
 * Find the best answer-key entry for a question.
 *
 * The question title and any metadata aliases are compared against each
 * entry's questionText / normalizedQuestionText. The returned match type is
 * one of 'exact' (1), 'normalized' (0.95), 'fuzzy' (0.6..0.94, including the
 * containment tier at 0.7) or 'none' with a null entry.
 */
export function matchQuestionEntry(question: NormalizedQuestion, dataset: AnswerDataset): QuestionEntryMatch {
  const entries = dataset.entries;
  if (!entries || entries.length === 0) return { entry: null, matchType: 'none', score: 0 };

  const queries = [question.title, ...getQuestionAliases(question)];
  const normalizedQueries = queries.map((q) => normalizeText(q));

  const fuse = buildEntryFuse(entries);
  const fuzzyCandidates = new Set<AnswerKeyEntry>();
  for (const query of queries) {
    if (query.trim().length < 3) continue;
    for (const hit of fuse.search(query)) fuzzyCandidates.add(hit.item);
  }

  let best: QuestionEntryMatch = { entry: null, matchType: 'none', score: 0 };
  for (const entry of entries) {
    const targetNormalized = entry.normalizedQuestionText || normalizeText(entry.questionText);
    const result = runLadder(queries, normalizedQueries, entry.questionText, targetNormalized, fuzzyCandidates.has(entry));
    if (result.score > best.score) {
      best = { entry, matchType: result.matchType, score: result.score };
    }
  }
  return best;
}

/**
 * Match a free-form answer text against a question's options.
 *
 * Tiers per option: raw equality with label/value (1), normalized equality
 * (0.95), word similarity >= 0.75 (0.75..0.9), and synonym-group membership
 * (0.85, bidirectional and normalized). The best-scoring option wins; ties
 * resolve to the earliest option. Returns null when nothing matches.
 */
export function matchOptionLabels(
  answerText: string,
  options: FormOption[],
): { optionId: string; label: string; score: number } | null {
  const needle = answerText.trim();
  if (!needle || options.length === 0) return null;

  let best: { optionId: string; label: string; score: number } | null = null;
  for (const option of options) {
    let score = 0;
    if (option.label === needle || (option.value !== undefined && option.value === needle)) {
      score = 1;
    } else {
      const normalizedNeedle = normalizeText(needle);
      const normalizedLabel = normalizeText(option.label);
      const normalizedValue = option.value !== undefined ? normalizeText(option.value) : '';
      if (normalizedNeedle && (normalizedNeedle === normalizedLabel || (normalizedValue && normalizedNeedle === normalizedValue))) {
        score = 0.95;
      } else {
        const sim = Math.max(similarity(needle, option.label), option.value !== undefined ? similarity(needle, option.value) : 0);
        if (sim >= 0.75) {
          score = Math.min(sim, 0.9);
        } else if (sameSynonymGroup(needle, option.label)) {
          score = 0.85;
        } else if (option.value !== undefined && sameSynonymGroup(needle, option.value)) {
          score = 0.85;
        }
      }
    }
    if (score > 0 && (best === null || score > best.score)) {
      best = { optionId: option.id, label: option.label, score };
    }
  }
  return best;
}

/**
 * Find the memory snippet whose key matches the question title (or one of its
 * metadata aliases) via the same ladder used for answer-key entries, e.g. key
 * 'email' matches the question 'What is your email address?' through the
 * containment tier. Returns null when no snippet matches.
 */
export function matchMemorySnippet(question: NormalizedQuestion, snippets: MemorySnippet[]): MemorySnippet | null {
  if (!snippets || snippets.length === 0) return null;

  const queries = [question.title, ...getQuestionAliases(question)];
  const normalizedQueries = queries.map((q) => normalizeText(q));

  const fuse = buildSnippetFuse(snippets);
  const fuzzyCandidates = new Set<MemorySnippet>();
  for (const query of queries) {
    if (query.trim().length < 3) continue;
    for (const hit of fuse.search(query)) fuzzyCandidates.add(hit.item);
  }

  let bestSnippet: MemorySnippet | null = null;
  let bestScore = 0;
  for (const snippet of snippets) {
    const targetNormalized = normalizeText(snippet.key);
    const result = runLadder(queries, normalizedQueries, snippet.key, targetNormalized, fuzzyCandidates.has(snippet));
    if (result.score > bestScore) {
      bestScore = result.score;
      bestSnippet = snippet;
    }
  }
  return bestSnippet;
}
