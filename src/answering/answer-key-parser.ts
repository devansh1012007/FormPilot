/**
 * Answer key ingestion: parse user-provided answer keys in JSON, YAML, CSV,
 * Markdown or plain text into the unified {@link AnswerDataset} model.
 *
 * The auto-detection order is JSON, YAML, CSV, Markdown, plain text; the
 * first format that yields at least one entry wins. An explicitly requested
 * format skips detection entirely and throws a descriptive error when the
 * text cannot be parsed in that format. This module also exposes the shared
 * {@link parseKeyValue} helper used by the memory parser.
 */
import Papa from 'papaparse';
import yaml from 'yaml';
import type { AnswerDataset, AnswerKeyEntry } from '../shared/types';
import type { AnswerKeyFormat } from '../shared/messaging';
import { normalizeText } from '../shared/utils';

/**
 * Parse an answer key document into an {@link AnswerDataset}.
 *
 * @param text Raw file contents (UTF-8, optional BOM, any line endings).
 * @param format Explicit format or 'auto' for detection.
 * @param source Source label stored on every entry (file name / key name).
 * @throws Error when nothing parseable is found.
 */
export function parseAnswerKey(text: string, format: AnswerKeyFormat, source: string): AnswerDataset {
  const clean = text.replace(/^\uFEFF/, '').trim();
  if (!clean) throw new Error(`Answer key "${source}" is empty`);

  if (format !== 'auto') {
    let entries: AnswerKeyEntry[];
    try {
      entries = PARSERS[format](clean, source);
    } catch (error) {
      throw new Error(
        `Answer key "${source}" could not be parsed as ${format}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (entries.length === 0) {
      throw new Error(`Answer key "${source}" contained no question/answer entries when parsed as ${format}`);
    }
    return { entries, source, format };
  }

  for (const candidate of AUTO_DETECT_ORDER) {
    try {
      const entries = PARSERS[candidate](clean, source);
      if (entries.length > 0) return { entries, source, format: candidate };
    } catch {
      // Format rejected the document; try the next one.
    }
  }
  throw new Error(
    `Answer key "${source}" could not be parsed: unrecognized format (tried JSON, YAML, CSV, Markdown, plain text)`,
  );
}

/** A single key/value pair, e.g. a memory fact. */
export interface KeyValuePair {
  key: string;
  value: string;
}

/**
 * Parse plain key/value lines: 'key: value', 'key - value', markdown list
 * markers, bold keys and 'Answer:' prefixes are handled. Lines that do not
 * contain a recognizable pair are skipped. Shared with the memory parser.
 */
export function parseKeyValue(text: string): KeyValuePair[] {
  const out: KeyValuePair[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    line = line.replace(/^[-*+]\s+/, '');
    if (!line || line.startsWith('#')) continue;

    const bold = line.match(/^\*\*(.+?)\s*:?\s*\*\*\s*:?\s*(.+)$/);
    if (bold && bold[1].trim().length >= 2 && bold[2].trim()) {
      out.push({ key: bold[1].trim(), value: bold[2].trim() });
      continue;
    }
    const colon = line.match(/^(.{2,120}?)\s*:\s*(.+)$/);
    if (colon) {
      out.push({ key: colon[1].trim(), value: colon[2].trim() });
      continue;
    }
    const dash = line.match(/^(.{2,120}?)\s+[-\u2013\u2014]\s+(.+)$/);
    if (dash) {
      out.push({ key: dash[1].trim(), value: dash[2].trim() });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Format parsers
// ---------------------------------------------------------------------------

const AUTO_DETECT_ORDER: ReadonlyArray<Exclude<AnswerKeyFormat, 'auto'>> = ['json', 'yaml', 'csv', 'markdown', 'txt'];

const PARSERS: Record<Exclude<AnswerKeyFormat, 'auto'>, (text: string, source: string) => AnswerKeyEntry[]> = {
  json: parseJsonKey,
  yaml: parseYamlKey,
  csv: parseCsvKey,
  markdown: parseMarkdownKey,
  txt: parseTxtKey,
};

/**
 * Keys that indicate a structured QA document rather than a question->answer
 * map (used to reject YAML/TXT documents that are really Q/A transcripts).
 */
const META_KEY_PATTERN = /^(q|a|question|answer|questions|answers|options)\d*$/;

/** Parse a JSON answer key (object map, array of records, or {questions: []}). */
function parseJsonKey(text: string, source: string): AnswerKeyEntry[] {
  return entriesFromValue(JSON.parse(text), source);
}

/** Parse a YAML answer key (array of records or a question->answer map). */
function parseYamlKey(text: string, source: string): AnswerKeyEntry[] {
  const data: unknown = yaml.parse(text);
  if (data === null || data === undefined) return [];
  return entriesFromValue(data, source);
}

/**
 * Convert a parsed JSON/YAML value into entries. Accepted shapes: an array of
 * {question|q, answer|a, options?} records, a {questions: [...]} wrapper, a
 * single {question, answer} record, or a Record<string, string|string[]> map.
 */
function entriesFromValue(data: unknown, source: string): AnswerKeyEntry[] {
  const out: AnswerKeyEntry[] = [];
  if (Array.isArray(data)) {
    for (const item of data) {
      if (!isPlainObject(item)) continue;
      const entry = entryFromRecord(item, source);
      if (entry) out.push(entry);
    }
    return out;
  }
  if (!isPlainObject(data)) return out;

  const questionsField = data['questions'];
  if (Array.isArray(questionsField)) {
    for (const item of questionsField) {
      if (!isPlainObject(item)) continue;
      const entry = entryFromRecord(item, source);
      if (entry) out.push(entry);
    }
    return out;
  }

  const question = typeof data['question'] === 'string' ? data['question'] : typeof data['q'] === 'string' ? data['q'] : undefined;
  const answer = data['answer'] !== undefined ? data['answer'] : data['a'];
  if (question !== undefined && answer !== undefined) {
    const entry = entryFromRecord(data, source);
    if (entry) out.push(entry);
    return out;
  }

  const keys = Object.keys(data);
  if (keys.length === 0) return out;
  let allScalar = true;
  for (const [key, value] of Object.entries(data)) {
    if (META_KEY_PATTERN.test(normalizeText(key)) || !isScalarAnswer(value)) {
      allScalar = false;
      break;
    }
  }
  if (!allScalar) return out;
  for (const [key, value] of Object.entries(data)) {
    const entry = makeEntry(key, answerVariants(value), source);
    if (entry) out.push(entry);
  }
  return out;
}

/** Build one entry from a {question|q, answer|a, options?} record. */
function entryFromRecord(record: Record<string, unknown>, source: string): AnswerKeyEntry | null {
  const question = typeof record['question'] === 'string' && record['question'].trim() ? record['question'] : typeof record['q'] === 'string' && record['q'].trim() ? record['q'] : undefined;
  const answer = record['answer'] !== undefined ? record['answer'] : record['a'];
  if (question === undefined || answer === undefined) return null;
  const answers = answerVariants(answer);
  if (record['options'] !== undefined) {
    for (const variant of answerVariants(record['options'])) {
      if (!answers.includes(variant)) answers.push(variant);
    }
  }
  const metadata = record['options'] !== undefined ? { options: record['options'] } : undefined;
  return makeEntry(question, answers, source, metadata);
}

/** Parse a CSV answer key with question/answer[/options] headers or headerless 2+ columns. */
function parseCsvKey(text: string, source: string): AnswerKeyEntry[] {
  const parsed = Papa.parse(cleanCsvText(text), { skipEmptyLines: 'greedy' });
  const rows = (parsed.data ?? []).filter((row): row is string[] => Array.isArray(row));
  const meaningful = rows.filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''));
  if (meaningful.length === 0) return [];

  const header = meaningful[0].map((cell) => normalizeText(String(cell ?? '')));
  let questionCol = -1;
  let answerCol = -1;
  let optionsCol = -1;
  for (let i = 0; i < header.length; i++) {
    if (header[i] === 'question' && questionCol < 0) questionCol = i;
    else if (header[i] === 'answer' && answerCol < 0) answerCol = i;
    else if (header[i] === 'options' && optionsCol < 0) optionsCol = i;
  }

  const out: AnswerKeyEntry[] = [];
  if (questionCol >= 0 && answerCol >= 0) {
    for (let i = 1; i < meaningful.length; i++) {
      const entry = csvRowToEntry(meaningful[i], questionCol, answerCol, optionsCol, source);
      if (entry) out.push(entry);
    }
    return out;
  }

  // Headerless: expect at least half the rows to carry two or more columns.
  const twoColumnRows = meaningful.filter((row) => row.filter((cell) => String(cell ?? '').trim() !== '').length >= 2);
  if (twoColumnRows.length < Math.ceil(meaningful.length / 2)) return [];
  for (const row of meaningful) {
    const entry = csvRowToEntry(row, 0, 1, 2, source);
    if (entry) out.push(entry);
  }
  return out;
}

/** Convert one CSV row into an entry; returns null for rows without a question. */
function csvRowToEntry(
  row: string[],
  questionCol: number,
  answerCol: number,
  optionsCol: number,
  source: string,
): AnswerKeyEntry | null {
  const question = String(row[questionCol] ?? '').trim();
  const answer = String(row[answerCol] ?? '').trim();
  if (!question) return null;
  const answers: string[] = [];
  for (const variant of answerVariants(answer)) {
    if (!answers.includes(variant)) answers.push(variant);
  }
  if (optionsCol >= 0 && row.length > optionsCol) {
    const options = String(row[optionsCol] ?? '').trim();
    for (const variant of options.split(/\s*[|;]\s*/)) {
      const trimmed = variant.trim();
      if (trimmed && !answers.includes(trimmed)) answers.push(trimmed);
    }
  }
  return makeEntry(question, answers, source);
}

/** Papa is occasionally confused by stray wrapping quotes; keep lines intact. */
function cleanCsvText(text: string): string {
  return text.replace(/^["'](.*)["']$/s, '$1');
}

/** Parse a Markdown answer key ('## question' + answer line, '**q:** a', '- q - a', 'q: a'). */
function parseMarkdownKey(text: string, source: string): AnswerKeyEntry[] {
  const out: AnswerKeyEntry[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;

    const heading = trimmed.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (heading) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length) {
        const next = lines[j].trim();
        if (!/^#{1,6}\s/.test(next)) {
          const entry = makeEntry(heading[1].trim(), answerVariants(cleanAnswerLine(next)), source);
          if (entry) out.push(entry);
          i = j;
        }
      }
      continue;
    }

    // 'Q: ... A: ...' transcripts are handled by the plain-text parser.
    if (/^\s*Q\s*\d*\s*[.):\u2013\u2014-]/i.test(trimmed)) continue;

    const bold = trimmed.match(/^\*\*(.+?)\s*:?\s*\*\*\s*:?\s*(.+)$/);
    if (bold) {
      const entry = makeEntry(stripTrailingColon(bold[1].trim()), answerVariants(bold[2].trim()), source);
      if (entry) out.push(entry);
      continue;
    }

    const list = trimmed.match(/^[-*+]\s+(.+)$/);
    if (list) {
      const split = splitOnDash(list[1]);
      if (split) {
        const entry = makeEntry(split[0].trim(), answerVariants(split[1].trim()), source);
        if (entry) out.push(entry);
        continue;
      }
    }

    const colon = trimmed.match(/^(.{3,200}?)\s*:\s*(.+)$/);
    if (colon && !colon[1].includes('://')) {
      const entry = makeEntry(colon[1].trim(), answerVariants(colon[2].trim()), source);
      if (entry) out.push(entry);
    }
  }
  return out;
}

/** Parse a plain-text answer key ('Q: ... A: ...', 'q: a', 'q - a' per line). */
function parseTxtKey(text: string, source: string): AnswerKeyEntry[] {
  const out: AnswerKeyEntry[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.trim();
    if (!line) continue;
    line = line.replace(/^[-*+]\s+/, '');
    if (!line || line.startsWith('#')) continue;

    const qa = line.match(/^\s*Q\s*\d*\s*[.):\u2013\u2014-]\s*(.+)\s+A\s*[.):\u2013\u2014-]\s*(.+)$/i);
    if (qa) {
      const entry = makeEntry(qa[1].trim(), answerVariants(qa[2].trim()), source);
      if (entry) out.push(entry);
      continue;
    }

    const colon = line.match(/^(.{3,200}?)\s*:\s*(.+)$/);
    if (colon && !colon[1].includes('://')) {
      const entry = makeEntry(colon[1].trim(), answerVariants(colon[2].trim()), source);
      if (entry) out.push(entry);
      continue;
    }

    const dash = splitOnDash(line);
    if (dash) {
      const question = dash[0].trim().replace(/^\s*Q\s*\d*\s*[.):\u2013\u2014-]\s*/i, '');
      const entry = makeEntry(question, answerVariants(dash[1].trim()), source);
      if (entry) out.push(entry);
    }
  }
  return out;
}

/** Split 'question - answer' on the first spaced dash; null when no dash. */
function splitOnDash(line: string): [string, string] | null {
  const match = line.match(/^(.{3,200}?)\s+[-\u2013\u2014]\s+(.+)$/);
  return match ? [match[1], match[2]] : null;
}

/** Strip 'A:'/'Answer:' prefixes, bold markers and list markers from answer lines. */
function cleanAnswerLine(line: string): string {
  let t = line.trim().replace(/^[-*+]\s+/, '');
  const bold = t.match(/^\*\*(?:answer|a)?\s*:?\s*\*\*\s*:?\s*(.+)$/i);
  if (bold) t = bold[1];
  else {
    const prefix = t.match(/^(?:answer|a)\s*[:\u2013\u2014-]\s*(.+)$/i);
    if (prefix) t = prefix[1];
  }
  return t.trim();
}

function stripTrailingColon(text: string): string {
  return text.replace(/[:\uFF1A]\s*$/, '');
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Build a normalized entry; null when the question or answers are empty. */
function makeEntry(
  questionText: string,
  answers: string[],
  source: string,
  metadata?: Record<string, unknown>,
): AnswerKeyEntry | null {
  const question = questionText.trim();
  const cleaned = answers.map((a) => a.trim()).filter((a) => a.length > 0);
  if (!question || cleaned.length === 0) return null;
  return {
    questionText: question,
    normalizedQuestionText: normalizeText(question),
    answers: cleaned,
    source,
    metadata,
  };
}

/** Normalize an answer value to string[] (primary first, pipe-separated variants split). */
function answerVariants(value: unknown): string[] {
  const out: string[] = [];
  const push = (v: string): void => {
    const trimmed = v.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  if (typeof value === 'string') {
    for (const part of value.split('|')) push(part);
  } else if (typeof value === 'number' || typeof value === 'boolean') {
    push(String(value));
  } else if (Array.isArray(value)) {
    for (const item of value) {
      for (const variant of answerVariants(item)) push(variant);
    }
  }
  return out;
}

/** True for values usable as answers in a question->answer map. */
function isScalarAnswer(value: unknown): boolean {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.every((item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean');
  return false;
}

/** Narrow unknown to a plain record object. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
