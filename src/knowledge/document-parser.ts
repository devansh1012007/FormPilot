/**
 * Format-aware document parsing for uploaded answer keys and attachments.
 *
 * Light parsers (`yaml`, `papaparse`) are imported statically; the heavy
 * parsers (`xlsx`, `mammoth`, `pdfjs-dist`) are loaded with dynamic imports so
 * they stay out of the service worker bundle until actually needed. Every
 * parse path is defensive: failures are reported in `meta.error` instead of
 * throwing, so callers can always index whatever text was recovered.
 */
import { parse as parseCsvTable } from 'papaparse';
import { parse as parseYamlTable } from 'yaml';

/** The result of parsing a document: recovered plain text plus metadata. */
export interface ParsedDocument {
  /** Best-effort plain-text representation of the document. */
  text: string;
  /** Format metadata; parse failures are reported as `{ error: string }`. */
  meta: Record<string, unknown>;
}

/**
 * Parse a document by file-name extension (with optional MIME hint).
 *
 * Supported extensions: `.txt`, `.md`, `.markdown`, `.csv`, `.json`, `.yaml`,
 * `.yml`, `.xlsx`, `.xls`, `.docx`, `.pdf`. Unknown extensions fall back to a
 * UTF-8 decode attempt. Parse failures resolve to `{ text: '', meta: { error } }`.
 *
 * @param name File name (the extension drives dispatch).
 * @param content Raw text or binary bytes of the document.
 * @param mime Optional MIME type hint (reserved for future dispatch rules).
 */
export async function parseDocument(
  name: string,
  content: string | ArrayBuffer,
  mime?: string,
): Promise<ParsedDocument> {
  const ext = extensionOf(name);
  switch (ext) {
    case 'txt':
    case 'md':
    case 'markdown':
      return { text: asText(content), meta: { format: ext } };
    case 'csv':
      return parseCsv(content);
    case 'json':
      return parseJson(content);
    case 'yaml':
    case 'yml':
      return parseYamlDocument(content);
    case 'xlsx':
    case 'xls':
      return parseXlsx(content);
    case 'docx':
      return parseDocx(content);
    case 'pdf':
      return parsePdf(content);
    default:
      return parseUnknown(content, ext, mime);
  }
}

/** Lower-cased extension of a file name, or '' when there is none. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** Decode `string | ArrayBuffer` content as UTF-8 text (never throws). */
function asText(content: string | ArrayBuffer): string {
  return typeof content === 'string' ? content : new TextDecoder().decode(content);
}

/** Human-readable message for an unknown error value. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** CSV: rows joined with ' | ' per line. */
function parseCsv(content: string | ArrayBuffer): ParsedDocument {
  try {
    const csv = asText(content);
    const result = parseCsvTable<string[]>(csv);
    const rows = result.data.filter((row) => row.length > 0);
    return {
      text: rows.map((row) => row.join(' | ')).join('\n'),
      meta: { format: 'csv', rows: rows.length },
    };
  } catch (error) {
    return { text: '', meta: { format: 'csv', error: `csv parse failed: ${messageOf(error)}` } };
  }
}

/** JSON: normalized pretty-printed representation. */
function parseJson(content: string | ArrayBuffer): ParsedDocument {
  try {
    const value: unknown = JSON.parse(asText(content));
    return { text: JSON.stringify(value, null, 2), meta: { format: 'json' } };
  } catch (error) {
    return { text: '', meta: { format: 'json', error: `json parse failed: ${messageOf(error)}` } };
  }
}

/** YAML: parsed then stringified like JSON for uniform downstream chunking. */
function parseYamlDocument(content: string | ArrayBuffer): ParsedDocument {
  try {
    const value: unknown = parseYamlTable(asText(content));
    return { text: JSON.stringify(value, null, 2), meta: { format: 'yaml' } };
  } catch (error) {
    return { text: '', meta: { format: 'yaml', error: `yaml parse failed: ${messageOf(error)}` } };
  }
}

/** XLSX/XLS: each sheet converted to CSV, sheets joined with newlines. */
async function parseXlsx(content: string | ArrayBuffer): Promise<ParsedDocument> {
  try {
    const XLSX = await import('xlsx');
    const data = typeof content === 'string' ? content : new Uint8Array(content);
    const workbook = XLSX.read(data, typeof content === 'string' ? { type: 'base64' } : undefined);
    const sheets = workbook.SheetNames.map((sheetName) =>
      XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName]),
    );
    return {
      text: sheets.filter((sheet) => sheet.length > 0).join('\n'),
      meta: { format: 'xlsx', sheets: workbook.SheetNames },
    };
  } catch (error) {
    return { text: '', meta: { format: 'xlsx', error: `xlsx parse failed: ${messageOf(error)}` } };
  }
}

/** DOCX: raw text extracted with mammoth. */
async function parseDocx(content: string | ArrayBuffer): Promise<ParsedDocument> {
  try {
    const mammoth = await import('mammoth');
    const arrayBuffer =
      typeof content === 'string' ? encodeUtf8(content) : content;
    const result = await mammoth.extractRawText({ arrayBuffer });
    return { text: result.value, meta: { format: 'docx' } };
  } catch (error) {
    return { text: '', meta: { format: 'docx', error: `docx parse failed: ${messageOf(error)}` } };
  }
}

/** PDF: text items joined per page; requires the pdf.js worker. */
async function parsePdf(content: string | ArrayBuffer): Promise<ParsedDocument> {
  try {
    const pdfjs = await import('pdfjs-dist');
    try {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        'pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url,
      ).toString();
    } catch {
      // Worker setup is best-effort; getDocument below surfaces real failures.
    }
    const data = typeof content === 'string' ? encodeUtf8(content) : new Uint8Array(content);
    const doc = await pdfjs.getDocument({ data }).promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const textContent = await page.getTextContent();
      pages.push(
        textContent.items
          .map((item) => ('str' in item ? item.str : ''))
          .join(' '),
      );
    }
    return { text: pages.join('\n'), meta: { format: 'pdf', pages: doc.numPages } };
  } catch {
    return { text: '', meta: { error: 'pdf worker unavailable' } };
  }
}

/**
 * Unknown extension: return string content as-is; attempt a strict UTF-8
 * decode for binary input and report `{ error: 'unsupported format' }` when
 * the bytes are not valid UTF-8 text.
 */
function parseUnknown(content: string | ArrayBuffer, ext: string, mime?: string): ParsedDocument {
  const format = ext || 'unknown';
  if (typeof content === 'string') {
    return { text: content, meta: { format, mime } };
  }
  try {
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(content);
    return { text: decoded, meta: { format, mime, encoding: 'utf-8' } };
  } catch {
    return { text: '', meta: { error: 'unsupported format', format, mime } };
  }
}

/** Encode a string to a fresh `ArrayBuffer` as UTF-8 bytes. */
function encodeUtf8(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
