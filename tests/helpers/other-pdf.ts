/** Writes small PDF files by hand, for features that a browser cannot print. */

export interface TestPage {
  /** Page content in PDF operators, see `line`. */
  content: string
  width?: number
  height?: number
  rotate?: number
  /** Dictionaries of annotations and form fields, without «<<» and «>>». */
  annotations?: string[]
}

export interface TestPdfOptions {
  /** The file claims to be encrypted with a password that nobody knows. */
  isEncrypted?: boolean
  /** Entries of the document information, e.g. an author. */
  info?: string
  /** Dictionary of an additional font F4, without «<<» and «>>». */
  font?: string
}

/** Text in Helvetica (F1), Helvetica-Bold (F2) or Times (F3); y counts from the bottom. */
export function line(text: string, x: number, y: number, size = 10, font = 'F1'): string {
  return `BT /${font} ${size} Tf ${x} ${y} Td (${escapeText(text)}) Tj ET\n`
}

export function escapeText(text: string): string {
  return text.replace(/[\\()]/g, '\\$&')
}

export function createPdf(pages: readonly TestPage[], { isEncrypted = false, info = '', font: additionalFont }: TestPdfOptions = {}): Uint8Array {
  const objects: string[] = []
  const add = (content: string) => objects.push(content)
  const font = (name: string) => `<< /Type /Font /Subtype /Type1 /BaseFont /${name} /Encoding /WinAnsiEncoding >>`

  add('') // 1: catalog
  add('') // 2: page tree
  add(font('Helvetica'))
  add(font('Helvetica-Bold'))
  add(font('Times-Roman'))
  add(additionalFont ? `<< /Type /Font ${additionalFont} >>` : font('Helvetica'))
  const resources = '<< /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R /Helv 3 0 R >> >>'
  const pageNumbers: number[] = []
  const fieldNumbers: number[] = []
  for (const { content, width = 595, height = 842, rotate = 0, annotations = [] } of pages) {
    const contentNumber = add(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)
    const annotationNumbers = annotations.map((annotation) => {
      const number = add(`<< /Type /Annot ${annotation} >>`)
      if (annotation.includes('/Widget')) fieldNumbers.push(number)
      return number
    })
    pageNumbers.push(add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Rotate ${rotate} /Resources ${resources} ` +
      `/Contents ${contentNumber} 0 R /Annots [${annotationNumbers.map((number) => `${number} 0 R`).join(' ')}] >>`,
    ))
  }
  objects[0] = `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fieldNumbers.map((number) => `${number} 0 R`).join(' ')}] /DR ${resources} /DA (/Helv 10 Tf 0 g) >> >>`
  objects[1] = `<< /Type /Pages /Count ${pageNumbers.length} /Kids [${pageNumbers.map((number) => `${number} 0 R`).join(' ')}] >>`
  const infoNumber = add(`<< ${info} >>`)

  let file = '%PDF-1.7\n'
  const offsets = objects.map((object, index) => {
    const offset = file.length
    file += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const start = file.length
  const entries = offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  const secret = '0'.repeat(64)
  const encryption = isEncrypted ? `/Encrypt << /Filter /Standard /V 1 /R 2 /P -4 /O <${secret}> /U <${secret}> >> /ID [<00> <00>]` : ''
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries}`
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${infoNumber} 0 R ${encryption} >>\nstartxref\n${start}\n%%EOF\n`
  // WinAnsiEncoding and latin1 agree on German letters.
  return Uint8Array.from(Buffer.from(file, 'latin1'))
}
