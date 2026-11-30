const ON = new Set(['1', 'true', 'yes', 'on'])

/**
 * OFFGRID_DEV_MODE decides when it is set. Otherwise the --dev-mode flag turns it on,
 * and it is on by default only when running from source.
 */
export function isDevMode(env: Record<string, string | undefined>, argv: string[], packaged: boolean): boolean {
  // `set NAME=1 && app` in cmd.exe leaves a trailing space in the value.
  const value = env['OFFGRID_DEV_MODE']?.trim().toLowerCase()
  if (value) return ON.has(value)
  return argv.includes('--dev-mode') || !packaged
}
