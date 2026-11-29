/**
 * Which PDFs the papers folder next to the website has (the dev server's `test/` folder).
 * Papers not in it are opened from Google Drive.
 */

let files: Set<string> | null = null;

export function setLocalPapers(names: string[]): void {
  files = new Set(names);
}

/** "unknown" until the library has loaded the folder's index. */
export function localPaper(file: string): "yes" | "no" | "unknown" {
  if (!files) return "unknown";
  return files.has(file) ? "yes" : "no";
}
