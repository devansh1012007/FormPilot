import { describe, expect, it } from 'vitest';
import { parseDocument } from '../../src/knowledge/document-parser';

describe('parseDocument', () => {
  it('passes .txt content through unchanged', async () => {
    const parsed = await parseDocument('notes.txt', 'hello world');
    expect(parsed.text).toBe('hello world');
    expect(parsed.meta.format).toBe('txt');
  });

  it('passes .md content through unchanged', async () => {
    const md = '# Heading\n\nSome *markdown* body.';
    const parsed = await parseDocument('readme.md', md);
    expect(parsed.text).toBe(md);
  });

  it('decodes txt input delivered as an ArrayBuffer', async () => {
    const bytes = new TextEncoder().encode('buffered text');
    const parsed = await parseDocument('notes.txt', bytes.buffer as ArrayBuffer);
    expect(parsed.text).toBe('buffered text');
  });

  it('joins csv rows with " | " per line', async () => {
    const parsed = await parseDocument('answers.csv', 'question,answer\nQ1,A1\nQ2,A2');
    expect(parsed.text).toBe('question | answer\nQ1 | A1\nQ2 | A2');
    expect(parsed.meta.rows).toBe(3);
  });

  it('normalizes json documents to pretty-printed text', async () => {
    const parsed = await parseDocument('data.json', '{"a":1,"b":"two"}');
    expect(parsed.text).toBe(JSON.stringify({ a: 1, b: 'two' }, null, 2));
  });

  it('parses yaml documents into normalized text', async () => {
    const parsed = await parseDocument('data.yaml', 'name: Alice\nage: 30\n');
    expect(parsed.text).toBe(JSON.stringify({ name: 'Alice', age: 30 }, null, 2));
  });

  it('parses .yml with the yaml path', async () => {
    const parsed = await parseDocument('data.yml', 'key: value');
    expect(parsed.text).toBe(JSON.stringify({ key: 'value' }, null, 2));
  });

  it('reports json parse failures in meta instead of throwing', async () => {
    const parsed = await parseDocument('bad.json', '{oops');
    expect(parsed.text).toBe('');
    expect(parsed.meta.error).toMatch(/json parse failed/);
  });

  it('reports yaml parse failures in meta instead of throwing', async () => {
    const parsed = await parseDocument('bad.yaml', 'a: [unclosed');
    expect(parsed.text).toBe('');
    expect(parsed.meta.error).toMatch(/yaml parse failed/);
  });

  it('attempts utf-8 passthrough for unknown extensions with string content', async () => {
    const parsed = await parseDocument('data.dat', 'plain text with a rare extension');
    expect(parsed.text).toBe('plain text with a rare extension');
  });

  it('decodes valid utf-8 buffers for unknown extensions', async () => {
    const bytes = new TextEncoder().encode('café unicode');
    const parsed = await parseDocument('blob.bin', bytes.buffer as ArrayBuffer);
    expect(parsed.text).toBe('café unicode');
  });

  it('returns unsupported format for undecodable binary input', async () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0xfd, 0x00]);
    const parsed = await parseDocument('blob.bin', bytes.buffer as ArrayBuffer);
    expect(parsed.text).toBe('');
    expect(parsed.meta.error).toBe('unsupported format');
  });

  it('parses xlsx workbooks built in-test', async () => {
    const XLSX = await import('xlsx');
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Name', 'Age'],
      ['Alice', 30],
      ['Bob', 41],
    ]);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, sheet, 'People');
    const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const parsed = await parseDocument('people.xlsx', buffer);
    expect(parsed.text).toContain('Alice');
    expect(parsed.text).toContain('Bob');
    expect(parsed.text).toContain('30');
    expect(parsed.meta.format).toBe('xlsx');
  });

  it('never throws for garbage xlsx input (SheetJS is lenient)', async () => {
    const bytes = new Uint8Array([1, 2, 3, 4, 5]);
    const parsed = await parseDocument('broken.xlsx', bytes.buffer as ArrayBuffer);
    // The parser is defensive: whatever happens, it resolves to a ParsedDocument.
    expect(typeof parsed.text).toBe('string');
    expect(parsed.meta.format).toBe('xlsx');
  });
});
