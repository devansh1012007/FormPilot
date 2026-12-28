import { describe, expect, it } from 'vitest';
import { extractPageContext, isJobApplicationPage } from '../../src/content/page-context';

describe('page context extraction', () => {
  it('classifies known ATS hosts and job application paths', () => {
    expect(isJobApplicationPage('https://boards.greenhouse.io/acme/jobs/123', '')).toBe(true);
    expect(isJobApplicationPage('https://example.com/careers/apply', '')).toBe(true);
    expect(isJobApplicationPage('https://example.com/contact', 'ordinary contact page')).toBe(false);
  });

  it('extracts bounded visible text and page metadata', () => {
    document.title = 'Software Engineer Application';
    const description = document.createElement('meta');
    description.name = 'description';
    description.content = 'Apply for this role';
    document.head.append(description);
    document.body.innerHTML = '<main><h1>Backend Engineer</h1><p>Apply for this job</p></main>';
    const context = extractPageContext(document, 'https://example.com/jobs/backend/apply');
    expect(context.title).toBe('Software Engineer Application');
    expect(context.description).toBe('Apply for this role');
    expect(context.visibleText).toContain('Apply for this job');
    expect(context.isJobApplication).toBe(true);
  });
});
