/**
 * Extracts visible page context for job-page classification and resume matching.
 * Hidden form values and script contents are deliberately excluded.
 */
import type { PageContext } from '../shared/types';

const ATS_HOSTS = [
  'greenhouse.io', 'lever.co', 'ashbyhq.com', 'myworkdayjobs.com', 'workday.com',
  'smartrecruiters.com', 'icims.com', 'taleo.net', 'jobvite.com', 'workable.com',
  'bamboohr.com', 'recruitee.com', 'teamtailor.com', 'breezy.hr', 'rippling.com',
];

const JOB_PATH = /\/(?:apply|application|jobs?|careers?|candidate|requisitions?)(?:\/|$)/i;
const JOB_COPY = /apply for (?:this )?(?:job|role)|job application|application form|submit (?:your )?application|careers at/i;

export function isJobApplicationPage(url: string, text: string): boolean {
  let hostname = '';
  let path = '';
  try {
    const parsed = new URL(url);
    hostname = parsed.hostname.toLowerCase();
    path = parsed.pathname;
  } catch {
    // URL may be absent in a test or browser edge case.
  }
  const knownHost = ATS_HOSTS.some((host) => hostname === host || hostname.endsWith('.' + host));
  return knownHost || JOB_PATH.test(path) || JOB_COPY.test(text.slice(0, 6000));
}

export function extractPageContext(doc: Document, url: string): PageContext {
  const title = (doc.title || doc.querySelector('h1')?.textContent || '').trim().slice(0, 300);
  const description = (
    doc.querySelector<HTMLMetaElement>('meta[name="description"]')?.content ||
    doc.querySelector<HTMLMetaElement>('meta[property="og:description"]')?.content ||
    ''
  ).trim().slice(0, 1200);
  const visibleText = (doc.body?.innerText || doc.body?.textContent || '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 14000);
  let hostname = '';
  try { hostname = new URL(url).hostname; } catch { /* keep empty */ }
  return {
    url, hostname, title, description, visibleText,
    isJobApplication: isJobApplicationPage(url, title + ' ' + description + ' ' + visibleText),
  };
}
