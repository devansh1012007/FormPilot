/**
 * Platform-aware logging with secret redaction.
 * Every log entry carries session / platform / adapter / question context so
 * failures can be attributed precisely (detection, extraction, matching,
 * field interaction, validation, navigation, submission).
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export type FailureCategory =
  | 'detection'
  | 'extraction'
  | 'answer'
  | 'matching'
  | 'field_interaction'
  | 'validation'
  | 'navigation'
  | 'submission'
  | 'other';

export interface LogEntry {
  level: LogLevel;
  category: FailureCategory;
  message: string;
  timestamp: string;
  sessionId?: string;
  platform?: string;
  adapterId?: string;
  adapterVersion?: string;
  questionId?: string;
  action?: string;
  result?: string;
  errorDetails?: string;
}

export interface LogSink {
  write(entry: LogEntry): void;
}

const SENSITIVE_KEY = /api[-_]?key|authorization|token|secret|password|credential|cookie/i;
const SENSITIVE_VALUE = /ghp_[A-Za-z0-9]+|sk-[A-Za-z0-9]+|Bearer\s+\S+/i;

/** Deep-clone a value, replacing anything that looks like a secret. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[max-depth]';
  if (typeof value === 'string') {
    return value.replace(SENSITIVE_VALUE, '[REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => redact(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY.test(key) ? '[REDACTED]' : redact(val, depth + 1);
    }
    return out;
  }
  return value;
}

/** Logger bound to a session/platform context; children inherit bindings. */
export class Logger {
  private readonly bindings: Partial<LogEntry>;

  constructor(
    private readonly sink: LogSink = { write: (entry) => console.log(JSON.stringify(entry)) },
    bindings: Partial<LogEntry> = {},
  ) {
    this.bindings = bindings;
  }

  child(bindings: Partial<LogEntry>): Logger {
    return new Logger(this.sink, { ...this.bindings, ...bindings });
  }

  private emit(level: LogLevel, message: string, binds?: Partial<LogEntry>, error?: unknown): void {
    this.sink.write({
      level,
      category: 'other',
      message,
      timestamp: new Date().toISOString(),
      ...this.bindings,
      ...binds,
      ...(error
        ? { errorDetails: redact(error instanceof Error ? `${error.name}: ${error.message}` : String(error)) as string }
        : {}),
    });
  }

  debug(message: string, binds?: Partial<LogEntry>): void {
    this.emit('debug', message, binds);
  }

  info(message: string, binds?: Partial<LogEntry>): void {
    this.emit('info', message, binds);
  }

  warn(message: string, binds?: Partial<LogEntry>, error?: unknown): void {
    this.emit('warn', message, binds, error);
  }

  error(message: string, binds?: Partial<LogEntry>, error?: unknown): void {
    this.emit('error', message, binds, error);
  }
}
