import path from 'path';

/** Everything the capture feature reads from the environment, read lazily (never at import time). */
export const CONSENT_TEXT_VERSION = 'mn-04-consent-v0.1-proposal';
export const PROTOCOL_VERSION = 'v0.1';
export const MAX_ORIGINAL_BYTES = 104_857_600; // 100 MiB, same cap as the schema
export const STORAGE_BUCKET = 'local-fs';

export class CaptureConfigError extends Error {
  constructor(public readonly code: string) { super(code); }
}

export type StorageEnv = 'dev' | 'test' | 'prod';

export interface CaptureConfig {
  databaseUrl: string;
  propertySalt: string;
  storageDir: string;
  storageEnv: StorageEnv;
  python: string;
  qcTimeoutMs: number;
  /** The consent wording is a proposal until owner approval of this exact version id. */
  consentApprovedVersion: string | null;
  /** Show the visible "DRAFT, not approved" marker. Always in non-production, and in production until approved. */
  consentDraft: boolean;
}

export const REPO_ROOT = path.resolve(__dirname, '..', '..');

export function loadCaptureConfig(env: NodeJS.ProcessEnv = process.env): CaptureConfig {
  // Deliberately NOT DATABASE_URL: capture data lives in its own database until owner approval for a rollout.
  const databaseUrl = (env.CAPTURE_DATABASE_URL ?? '').trim();
  if (!databaseUrl) throw new CaptureConfigError('capture_database_not_configured');
  const propertySalt = (env.CAPTURE_PROPERTY_SALT ?? '').trim();
  if (propertySalt.length < 16) throw new CaptureConfigError('capture_salt_not_configured');
  const rawEnv = (env.CAPTURE_STORAGE_ENV ?? 'dev').trim();
  if (rawEnv !== 'dev' && rawEnv !== 'test' && rawEnv !== 'prod') throw new CaptureConfigError('capture_storage_env_invalid');
  const timeout = Number.parseInt(env.PHOTO_QC_TIMEOUT_MS ?? '', 10);
  const approved = (env.CAPTURE_CONSENT_APPROVED_VERSION ?? '').trim() || null;
  const consentDraft = env.NODE_ENV !== 'production' || approved !== CONSENT_TEXT_VERSION;
  return {
    databaseUrl,
    propertySalt,
    storageDir: path.resolve(env.CAPTURE_STORAGE_DIR || path.join(process.cwd(), 'data', 'capture-originals')),
    storageEnv: rawEnv,
    python: (env.PHOTO_QC_PYTHON || 'python3').trim(),
    qcTimeoutMs: Number.isFinite(timeout) && timeout >= 1000 ? timeout : 30_000,
    consentApprovedVersion: approved,
    consentDraft,
  };
}
