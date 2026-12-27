/** Folders in which version 1.0 has put its copies beside the documents. */
const PATTERN = /^(?:Anonymisiert|Zurückgeführt) \d{4}-\d{2}-\d{2} \d{2}\.\d{2}( \(\d+\))?$/

export function isOutputFolder(name: string): boolean {
  return PATTERN.test(name.normalize('NFC'))
}
