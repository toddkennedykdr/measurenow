/**
 * MN-04 feature flag. The whole capture feature is OFF unless CAPTURE_UX_ENABLED is exactly "1" or "true".
 * This file has no imports and no side effects: with the flag off nothing else in this folder is loaded,
 * no database pool is created, no migration runs and no Python process is started.
 */
export function captureEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = (env.CAPTURE_UX_ENABLED ?? '').trim().toLowerCase();
  return v === '1' || v === 'true';
}
