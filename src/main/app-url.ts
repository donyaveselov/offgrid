import { fileURLToPath } from 'node:url'

/**
 * Whether a frame URL is the given file. Compares paths, because Chromium and Node
 * percent-encode characters such as `~` and `[` differently.
 */
export function isFileUrl(url: string, file: string): boolean {
  try {
    const path = fileURLToPath(url)
    return process.platform === 'win32' ? path.toLowerCase() === file.toLowerCase() : path === file
  } catch {
    return false
  }
}
