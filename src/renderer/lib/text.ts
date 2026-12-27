const numberFormat = new Intl.NumberFormat('de-CH')
const megabyteFormat = new Intl.NumberFormat('de-CH', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const longDate = new Intl.DateTimeFormat('de-CH', { day: 'numeric', month: 'long', year: 'numeric' })
const shortDate = new Intl.DateTimeFormat('de-CH', { dateStyle: 'short', timeStyle: 'short' })
const clockTime = new Intl.DateTimeFormat('de-CH', { hour: '2-digit', minute: '2-digit' })

export function formatNumber(value: number): string {
  return numberFormat.format(value)
}

export function quantity(value: number, singular: string, plural: string): string {
  return `${formatNumber(value)} ${value === 1 ? singular : plural}`
}

export const documentCount = (value: number) => quantity(value, 'Dokument', 'Dokumente')
export const documentCountDative = (value: number) => quantity(value, 'Dokument', 'Dokumenten')
export const personCount = (value: number) => quantity(value, 'Person', 'Personen')

/** Decimal units, like the Finder. */
export function fileSize(bytes: number): string {
  if (bytes < 1000) return quantity(bytes, 'Byte', 'Byte')
  if (bytes < 1_000_000) return `${formatNumber(Math.round(bytes / 1000))} KB`
  return `${megabyteFormat.format(bytes / 1_000_000)} MB`
}

export function dateAndTime(iso: string): string {
  const date = new Date(iso)
  return `${longDate.format(date)}, ${clockTime.format(date)}`
}

export function compactDate(iso: string): string {
  return shortDate.format(new Date(iso))
}

/** Works for macOS paths and for Windows paths during development. */
export function fileNameOf(path: string): string {
  return path.split(/[\\/]/).at(-1) ?? path
}

export function folderOf(path: string): string {
  return path.split(/[\\/]/).slice(0, -1).join('/')
}

const TYPE_NAMES: Record<string, string> = {
  docx: 'Word', docm: 'Word', dotx: 'Word', doc: 'Word',
  xlsx: 'Excel', xlsm: 'Excel',
  pptx: 'PowerPoint', pptm: 'PowerPoint',
  odt: 'OpenDocument', ods: 'OpenDocument', odp: 'OpenDocument',
  pdf: 'PDF', rtf: 'RTF', html: 'HTML', htm: 'HTML', md: 'Markdown', markdown: 'Markdown',
  csv: 'CSV', tsv: 'CSV', json: 'JSON',
}

export function documentType(fileName: string): string {
  const extension = fileName.split('.').at(-1)?.toLowerCase() ?? ''
  return TYPE_NAMES[extension] ?? 'Text'
}

const CANCELLED = 'Abgebrochen'

export function isCancelled(error: unknown): boolean {
  return readableError(error) === CANCELLED
}

export function readableError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
