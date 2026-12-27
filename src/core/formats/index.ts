import { DocumentError, type FormatHost, type OpenDocument } from '../types'
import type { InflateBudget } from './zip'

export { rawTexts } from './raw-text'

type Opener = (bytes: Uint8Array, host: FormatHost, budget?: InflateBudget) => Promise<OpenDocument>

/** Loaded on demand: the PDF reader alone is several megabytes. */
const OPENERS: Record<string, () => Promise<Opener>> = {
  '.docx': async () => (await import('./ooxml')).openDocx,
  '.docm': async () => (await import('./ooxml')).openDocx,
  '.dotx': async () => (await import('./ooxml')).openDocx,
  '.xlsx': async () => (await import('./ooxml')).openXlsx,
  '.xlsm': async () => (await import('./ooxml')).openXlsx,
  '.pptx': async () => (await import('./ooxml')).openPptx,
  '.pptm': async () => (await import('./ooxml')).openPptx,
  '.odt': async () => (await import('./odf')).openOdf,
  '.ods': async () => (await import('./odf')).openOdf,
  '.odp': async () => (await import('./odf')).openOdf,
  '.html': async () => (await import('./html')).openHtml,
  '.htm': async () => (await import('./html')).openHtml,
  '.txt': async () => (await import('./text')).openPlainText,
  '.text': async () => (await import('./text')).openPlainText,
  '.md': async () => (await import('./text')).openPlainText,
  '.markdown': async () => (await import('./text')).openPlainText,
  '.log': async () => (await import('./text')).openPlainText,
  '.json': async () => (await import('./text')).openJson,
  '.csv': async () => (await import('./text')).openDelimited,
  '.tsv': async () => (await import('./text')).openDelimited,
  '.rtf': async () => (await import('./rtf')).openRtf,
  '.doc': async () => (await import('./doc')).openDoc,
  '.pdf': async () => (await import('./pdf')).openPdf,
}

const EXPORT_HINT = 'Bitte als Word- oder PDF-Datei exportieren.'
const IMAGE_HINT = 'Bilder enthalten keinen lesbaren Text. Bitte zuerst mit Texterkennung (OCR) umwandeln.'
const REJECTED: Record<string, string> = {
  '.pages': `Pages-Dokumente können nicht gelesen werden. ${EXPORT_HINT}`,
  '.numbers': 'Numbers-Dokumente können nicht gelesen werden. Bitte als Excel-Datei exportieren.',
  '.key': 'Keynote-Dokumente können nicht gelesen werden. Bitte als PowerPoint-Datei exportieren.',
  '.xls': 'Das alte Excel-Format wird nicht unterstützt. Bitte als .xlsx speichern.',
  '.ppt': 'Das alte PowerPoint-Format wird nicht unterstützt. Bitte als .pptx speichern.',
  '.rtfd': `RTFD-Pakete können nicht gelesen werden. ${EXPORT_HINT}`,
  '.eml': `E-Mail-Dateien können nicht gelesen werden. ${EXPORT_HINT}`,
  '.msg': `E-Mail-Dateien können nicht gelesen werden. ${EXPORT_HINT}`,
  '.jpg': IMAGE_HINT, '.jpeg': IMAGE_HINT, '.png': IMAGE_HINT, '.heic': IMAGE_HINT,
  '.tif': IMAGE_HINT, '.tiff': IMAGE_HINT, '.gif': IMAGE_HINT, '.bmp': IMAGE_HINT,
}

export const SUPPORTED_EXTENSIONS: readonly string[] = Object.keys(OPENERS)

export function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  return dot <= 0 ? '' : fileName.slice(dot).toLowerCase()
}

/** German reason why a file cannot be processed, or null if it can. */
export function rejectionReason(fileName: string): string | null {
  const extension = extensionOf(fileName)
  if (extension in OPENERS) return null
  return REJECTED[extension] ?? (extension ? `Dateityp ${extension} wird nicht unterstützt.` : 'Dateien ohne Endung werden nicht unterstützt.')
}

/** `budget`: that of the container the document is embedded in. */
export async function openDocument(fileName: string, bytes: Uint8Array, host: FormatHost, budget?: InflateBudget): Promise<OpenDocument> {
  const reason = rejectionReason(fileName)
  if (reason) throw new DocumentError(reason)
  const open = await OPENERS[extensionOf(fileName)]!()
  return open(bytes, host, budget)
}
