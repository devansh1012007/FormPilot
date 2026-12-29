/**
 * Detect profile/memory documents before they reach the answer-key parser.
 * Markdown Q&A files remain valid answer keys; only strong profile signals
 * are redirected to the dedicated Memory files importer.
 */
export function isLikelyMemoryProfileFile(fileName: string, content: string): boolean {
  if (!/\.(?:md|markdown)$/i.test(fileName)) return false;

  const baseName = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  if (/^(?:candidate[-_ ]profile|profile|personal[-_ ]information|contact(?:[-_ ]information)?|resume|cv|memory)(?:[._-]|$)/i.test(baseName)) {
    return true;
  }

  const profileHeading =
    /^\s{0,3}#{1,3}\s*(?:candidate profile|professional profile|personal information|contact information|education|work experience|technical skills|projects)\s*#*\s*$/im;
  if (profileHeading.test(content)) return true;

  const knownProfileKeys = new Set([
    'name',
    'full name',
    'email',
    'phone',
    'location',
    'city',
    'address',
    'linkedin',
    'github',
    'university',
    'degree',
    'field of study',
    'graduation year',
    'technical skills',
    'skills',
    'work experience',
    'projects',
    'professional title',
    'target role',
  ]);
  const matchedKeys = new Set<string>();
  for (const line of content.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:[-*+]\s*)?(?:\*\*)?([^:*]{2,60}?)(?:\*\*)?:\s*\S/);
    const key = match?.[1]?.trim().toLowerCase();
    if (key && knownProfileKeys.has(key)) matchedKeys.add(key);
  }
  return matchedKeys.size >= 3;
}

/** Normalize a browser-provided file name to a safe storage key. */
export function normalizeMemoryFileName(fileName: string): string | null {
  const name = fileName.split(/[\\/]/).pop()?.trim() ?? '';
  if (!name || !/\.(?:md|markdown)$/i.test(name)) return null;
  if (name === '.' || name === '..') return null;
  return name;
}
