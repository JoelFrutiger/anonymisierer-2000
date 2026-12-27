import { DocumentError, type Block, type BlockKind, type FormatHost, type OpenDocument } from '../types'
import { applyEdits } from './edits'
import { extensionOf, openDocument } from './index'
import {
  ATTRIBUTE, ContainerDocument, MarkupPart, MarkupScanner, PackageNotes, TEXT, TEXT_WITH_ADDRESSES, URL_ATTRIBUTE,
  decodeRange, quoteReference, readAttributes, readFormula, readPart, sanitizeIdentifier, sanitizeSheetName, splitAtoms, textOfAtoms,
  unquoteReference, walkXml, withOfficeEscapes,
  type Atom, type BlockDraft, type Codec, type DraftKind, type MarkupAttribute, type NamespacePrefixes, type Renames, type XmlElement, type XmlVisitor,
} from './markup'
import { ZipArchive, createZip, newInflateBudget, type InflateBudget, type ZipEntry } from './zip'

type Family = 'word' | 'excel' | 'powerpoint'

export const openDocx = (bytes: Uint8Array, host: FormatHost): Promise<OpenDocument> => openPackage(bytes, host, 'word')
export const openXlsx = (bytes: Uint8Array, host: FormatHost): Promise<OpenDocument> => openPackage(bytes, host, 'excel')
export const openPptx = (bytes: Uint8Array, host: FormatHost): Promise<OpenDocument> => openPackage(bytes, host, 'powerpoint')

const FAMILY_NAMES: Record<Family, string> = {
  word: 'Word-Dokument',
  excel: 'Excel-Dokument',
  powerpoint: 'PowerPoint-Dokument',
}

/** Content type of the main part (without `application/` and `+xml`) -> file type. */
const MAIN_TYPES: Record<string, { family: Family; extension: string }> = {
  'vnd.openxmlformats-officedocument.wordprocessingml.document.main': { family: 'word', extension: '.docx' },
  'vnd.openxmlformats-officedocument.wordprocessingml.template.main': { family: 'word', extension: '.dotx' },
  'vnd.ms-word.document.macroenabled.main': { family: 'word', extension: '.docm' },
  'vnd.ms-word.template.macroenabledtemplate.main': { family: 'word', extension: '.dotm' },
  'vnd.openxmlformats-officedocument.spreadsheetml.sheet.main': { family: 'excel', extension: '.xlsx' },
  'vnd.openxmlformats-officedocument.spreadsheetml.template.main': { family: 'excel', extension: '.xltx' },
  'vnd.ms-excel.sheet.macroenabled.main': { family: 'excel', extension: '.xlsm' },
  'vnd.ms-excel.template.macroenabled.main': { family: 'excel', extension: '.xltm' },
  'vnd.openxmlformats-officedocument.presentationml.presentation.main': { family: 'powerpoint', extension: '.pptx' },
  'vnd.openxmlformats-officedocument.presentationml.template.main': { family: 'powerpoint', extension: '.potx' },
  'vnd.openxmlformats-officedocument.presentationml.slideshow.main': { family: 'powerpoint', extension: '.ppsx' },
  'vnd.openxmlformats-officedocument.presentationml.slide.main': { family: 'powerpoint', extension: '.sldx' },
  'vnd.ms-powerpoint.presentation.macroenabled.main': { family: 'powerpoint', extension: '.pptm' },
  'vnd.ms-powerpoint.template.macroenabled.main': { family: 'powerpoint', extension: '.potm' },
  'vnd.ms-powerpoint.slideshow.macroenabled.main': { family: 'powerpoint', extension: '.ppsm' },
}

const MAX_NESTING = 4

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

const TRANSITIONAL = 'http://schemas.openxmlformats.org/'
const STRICT = 'http://purl.oclc.org/ooxml/'
const MICROSOFT = 'http://schemas.microsoft.com/office/'

const NAMESPACES: NamespacePrefixes = {
  [`${TRANSITIONAL}wordprocessingml/2006/main`]: 'w',
  [`${STRICT}wordprocessingml/main`]: 'w',
  [`${TRANSITIONAL}spreadsheetml/2006/main`]: 'x',
  [`${STRICT}spreadsheetml/main`]: 'x',
  [`${TRANSITIONAL}presentationml/2006/main`]: 'p',
  [`${STRICT}presentationml/main`]: 'p',
  [`${TRANSITIONAL}drawingml/2006/main`]: 'a',
  [`${STRICT}drawingml/main`]: 'a',
  [`${TRANSITIONAL}drawingml/2006/chart`]: 'c',
  [`${STRICT}drawingml/chart`]: 'c',
  [`${TRANSITIONAL}drawingml/2006/wordprocessingDrawing`]: 'wp',
  [`${STRICT}drawingml/wordprocessingDrawing`]: 'wp',
  [`${TRANSITIONAL}drawingml/2006/spreadsheetDrawing`]: 'xdr',
  [`${STRICT}drawingml/spreadsheetDrawing`]: 'xdr',
  [`${TRANSITIONAL}officeDocument/2006/math`]: 'm',
  [`${STRICT}officeDocument/math`]: 'm',
  [`${TRANSITIONAL}officeDocument/2006/relationships`]: 'r',
  [`${STRICT}officeDocument/relationships`]: 'r',
  [`${TRANSITIONAL}officeDocument/2006/extended-properties`]: 'ep',
  [`${STRICT}officeDocument/extendedProperties`]: 'ep',
  [`${TRANSITIONAL}officeDocument/2006/custom-properties`]: 'op',
  [`${STRICT}officeDocument/customProperties`]: 'op',
  [`${TRANSITIONAL}officeDocument/2006/docPropsVTypes`]: 'vt',
  [`${STRICT}officeDocument/docPropsVTypes`]: 'vt',
  [`${TRANSITIONAL}package/2006/metadata/core-properties`]: 'cp',
  [`${TRANSITIONAL}package/2006/relationships`]: 'rel',
  [`${TRANSITIONAL}package/2006/content-types`]: 'ct',
  'http://purl.org/dc/elements/1.1/': 'dc',
  'urn:schemas-microsoft-com:vml': 'v',
  'urn:schemas-microsoft-com:office:office': 'o',
  [`${MICROSOFT}word/2010/wordml`]: 'w14',
  [`${MICROSOFT}word/2012/wordml`]: 'w15',
  [`${MICROSOFT}drawing/2012/chart`]: 'c15',
  [`${MICROSOFT}drawing/2014/chartex`]: 'cx',
  [`${MICROSOFT}excel/2006/main`]: 'xm',
  [`${MICROSOFT}spreadsheetml/2009/9/main`]: 'x14',
  [`${MICROSOFT}spreadsheetml/2010/11/main`]: 'x15',
  [`${MICROSOFT}spreadsheetml/2010/11/ac`]: 'x15ac',
  [`${MICROSOFT}drawing/2010/slicer`]: 'sle',
  [`${MICROSOFT}drawing/2012/timeslicer`]: 'tsle',
  [`${MICROSOFT}spreadsheetml/2018/threadedcomments`]: 'tc',
  [`${MICROSOFT}powerpoint/2010/main`]: 'p14',
  [`${MICROSOFT}powerpoint/2013/main/command`]: 'pc',
  [`${MICROSOFT}powerpoint/2018/8/main`]: 'p188',
  [`${MICROSOFT}tasks/2019/documenttasks`]: 'tasks',
  [`${MICROSOFT}thememl/2012/main`]: 'thm15',
}

/** copy: an encoded second version of the element */
type AttributeRole = DraftKind | 'url' | 'formula' | 'copy'
type AttributeRoles = Readonly<Record<string, AttributeRole>>

const VALUE: AttributeRoles = { 'w:val': 'meta' }
const CHANGE: AttributeRoles = { 'w:author': 'author' }
const DRAWING: AttributeRoles = { name: 'meta', descr: 'meta', title: 'meta' }
const THEME: AttributeRoles = { name: 'technical' }
const CHOICE: AttributeRoles = { 'w:lastValue': 'meta' }
const TOOLTIP: AttributeRoles = { tooltip: 'meta' }
const VALIDATION: AttributeRoles = { errorTitle: 'meta', error: 'meta', promptTitle: 'meta', prompt: 'meta' }
const VML: AttributeRoles = {
  id: 'meta', alt: 'meta', title: 'meta', string: 'meta', href: 'url', 'o:title': 'meta', 'o:alt': 'meta', 'o:href': 'url',
  'o:suggestedsigner': 'author', 'o:suggestedsigner2': 'meta', 'o:suggestedsigneremail': 'meta', 'o:signinginstructions': 'meta',
  'o:gfxdata': 'copy',
}
const TASK: AttributeRoles = { userName: 'author', userId: 'meta', title: 'meta' }

const ATTRIBUTE_ROLES: Readonly<Record<string, AttributeRoles>> = {
  'w:alias': VALUE, 'w:tag': VALUE, 'w:attr': VALUE, 'w:statusText': VALUE, 'w:helpText': VALUE, 'w:listEntry': VALUE,
  'w:query': VALUE, 'w:connectString': VALUE, 'w:udl': VALUE, 'w:table': VALUE, 'w:mailSubject': VALUE, 'w15:sectionTitle': VALUE,
  'w:tblCaption': VALUE, 'w:tblDescription': VALUE, 'w:dropDownList': CHOICE, 'w:comboBox': CHOICE, 'w:permStart': { 'w:ed': 'meta' },
  'w:docVar': { 'w:name': 'meta', 'w:val': 'meta' },
  'w:listItem': { 'w:displayText': 'meta', 'w:value': 'meta' },
  'w:hyperlink': { 'w:tooltip': 'meta', 'w:anchor': 'meta', 'w:docLocation': 'meta' },
  'w:fldSimple': { 'w:instr': 'meta' },
  'w:comment': { 'w:author': 'author', 'w:initials': 'author' },
  'w:ins': CHANGE, 'w:del': CHANGE, 'w:moveFrom': CHANGE, 'w:moveTo': CHANGE,
  'w:moveFromRangeStart': CHANGE, 'w:moveToRangeStart': CHANGE,
  'w:cellIns': CHANGE, 'w:cellDel': CHANGE, 'w:cellMerge': CHANGE, 'w:numberingChange': CHANGE,
  'w:pPrChange': CHANGE, 'w:rPrChange': CHANGE, 'w:sectPrChange': CHANGE,
  'w:tblPrChange': CHANGE, 'w:tblPrExChange': CHANGE, 'w:trPrChange': CHANGE, 'w:tcPrChange': CHANGE,
  'w:customXmlInsRangeStart': CHANGE, 'w:customXmlDelRangeStart': CHANGE,
  'w:customXmlMoveFromRangeStart': CHANGE, 'w:customXmlMoveToRangeStart': CHANGE,
  'w14:conflictIns': CHANGE, 'w14:conflictDel': CHANGE,
  'w14:customXmlConflictInsRangeStart': CHANGE, 'w14:customXmlConflictDelRangeStart': CHANGE,
  'w15:person': { 'w15:author': 'author' },
  'w15:presenceInfo': { 'w15:userId': 'meta' },
  'wp:docPr': DRAWING, 'o:signatureline': VML,
  'a:theme': THEME, 'a:clrScheme': THEME, 'a:fontScheme': THEME, 'a:fmtScheme': THEME, 'thm15:themeFamily': THEME,
  'a:hlinkClick': TOOLTIP, 'a:hlinkHover': TOOLTIP, 'a:hlinkMouseOver': TOOLTIP,

  'x:sheet': {}, 'x:sheetName': {}, 'x:worksheetSource': {}, 'x:dataRef': {}, 'x:sheetPr': {},
  'x:definedName': { comment: 'meta', description: 'meta', help: 'meta', statusBar: 'meta', customMenu: 'meta', refersTo: 'formula' },
  'x:tableColumn': { totalsRowLabel: 'meta', uniqueName: 'meta' },
  'x:table': { comment: 'meta' },
  'x:hyperlink': { location: 'formula', display: 'meta', tooltip: 'meta' },
  'x:dataValidation': VALIDATION, 'x14:dataValidation': VALIDATION,
  'x:cfRule': { text: 'meta' },
  'x:filter': { val: 'meta' }, 'x:customFilter': { val: 'meta' },
  'x:cacheField': { name: 'meta', caption: 'meta' }, 'x:s': { v: 'meta' }, 'x:item': { n: 'meta' },
  'x:pivotTableDefinition': {
    name: 'meta', dataCaption: 'meta', grandTotalCaption: 'meta', rowHeaderCaption: 'meta', colHeaderCaption: 'meta', tag: 'meta',
  },
  'x:pivotField': { name: 'meta', subtotalCaption: 'meta' }, 'x:dataField': { name: 'meta' },
  'x:pivotCacheDefinition': { refreshedBy: 'author' },
  'x14:slicerCacheDefinition': { sourceName: 'meta' }, 'x15:timelineCacheDefinition': { sourceName: 'meta' },
  'x14:slicer': { name: 'meta', caption: 'meta' }, 'x15:timeline': { name: 'meta', caption: 'meta' },
  'sle:slicer': { name: 'meta' }, 'tsle:timeslicer': { name: 'meta' },
  'x:customWorkbookView': { name: 'meta' },
  'x:fileSharing': { userName: 'author' },
  'x:header': { userName: 'author' }, 'x:userInfo': { name: 'author' },
  'x:scenario': { name: 'meta', user: 'author', comment: 'meta' },
  'x:protectedRange': { name: 'meta' }, 'x:control': { name: 'meta' },
  'x:connection': { name: 'meta', description: 'meta', sourceFile: 'meta', odcFile: 'meta' },
  'x:dbPr': { connection: 'meta', command: 'meta' }, 'x:textPr': { sourceFile: 'meta' }, 'x:webPr': { url: 'url' },
  'x:queryTable': { name: 'meta' }, 'x:queryTableField': { name: 'meta' },
  'x14:formControlPr': { fmlaLink: 'formula', fmlaRange: 'formula', fmlaTxbx: 'formula', fmlaGroup: 'formula' },
  'x:ddeLink': { ddeTopic: 'meta' }, 'x:webPublishItem': { sourceObject: 'meta', title: 'meta', destinationFile: 'meta' },
  'xdr:sp': { textlink: 'formula' },
  'tc:person': { displayName: 'author', userId: 'meta' },

  'p:cmAuthor': { name: 'author', initials: 'author' },
  'p188:author': { name: 'author', initials: 'author', userId: 'meta' },
  'pc:chgData': { name: 'author', userId: 'meta' },
  'p:tag': { val: 'meta' }, 'p:cSld': { name: 'meta' }, 'p:custShow': { name: 'meta' }, 'p:control': { name: 'meta' },
  'p14:section': { name: 'meta' }, 'p14:bmk': { name: 'meta' },
  'op:property': { name: 'meta', linkTarget: 'meta' },
}

const knownAttributeRoles = new Map<string, AttributeRoles | null>()

function attributeRolesOf(elementName: string): AttributeRoles | null {
  let roles = knownAttributeRoles.get(elementName)
  if (roles === undefined) {
    roles = ATTRIBUTE_ROLES[elementName] ??
      // Shapes and pictures have this element in more than ten namespaces.
      (elementName.endsWith(':cNvPr') ? DRAWING : elementName.startsWith('v:') ? VML : elementName.startsWith('tasks:') ? TASK : null)
    knownAttributeRoles.set(elementName, roles)
  }
  return roles
}

/**
 * What the text directly inside an element is.
 * run    part of the paragraph around it
 * empty  a name that is always removed
 */
type TextRole = BlockKind | 'run' | 'formula' | 'header' | 'value' | 'empty'

const TEXT_ROLES: Readonly<Record<string, TextRole>> = {
  'w:t': 'run', 'w:delText': 'run', 'w:instrText': 'run', 'w:delInstrText': 'run', 'a:t': 'run', 'm:t': 'run', 'x:t': 'run',
  'c:v': 'body', 'cx:v': 'body', 'cx:pt': 'body', 'c:name': 'meta',
  'c:f': 'formula', 'cx:f': 'formula', 'c15:f': 'formula', 'c15:sqref': 'formula',
  'x:v': 'value',
  'x:f': 'formula', 'x:formula': 'formula', 'x:formula1': 'formula', 'x:formula2': 'formula', 'x:definedName': 'formula',
  'x:calculatedColumnFormula': 'formula', 'x:totalsRowFormula': 'formula', 'xm:f': 'formula',
  'x:oddHeader': 'header', 'x:oddFooter': 'header', 'x:evenHeader': 'header', 'x:evenFooter': 'header',
  'x:firstHeader': 'header', 'x:firstFooter': 'header',
  'x:author': 'author',
  'tc:text': 'body', 'p:text': 'body',
  'dc:creator': 'empty', 'cp:lastModifiedBy': 'empty', 'ep:Manager': 'empty', 'ep:Company': 'empty',
  'dc:title': 'meta', 'dc:subject': 'meta', 'dc:description': 'meta',
  'cp:keywords': 'meta', 'cp:category': 'meta', 'cp:contentStatus': 'meta',
  'ep:Template': 'meta', 'ep:HyperlinkBase': 'meta',
  'vt:lpstr': 'meta', 'vt:lpwstr': 'meta', 'vt:bstr': 'meta',
}

const PARAGRAPHS: ReadonlySet<string> = new Set(['w:p', 'a:p', 'x:si', 'x:is', 'x:text', 'div'])

/** Elements inside a paragraph that stand for a character. */
const INLINE_CHARACTERS: Readonly<Record<string, string>> = {
  'w:br': '\n', 'w:cr': '\n', 'a:br': '\n', br: '\n', 'w:ptab': '\t', 'w:sym': ' ',
}

const EXCEL_TEXT = withOfficeEscapes(TEXT)
const EXCEL_ATTRIBUTE = withOfficeEscapes(ATTRIBUTE)

/** Codes such as `&L` (left part) or `&"Arial,Bold"` in Excel headers; the & itself is an entity. */
const HEADER_CODE = '&amp;(?:&amp;|(?:"|&quot;)[^"&]*(?:"|&quot;)|\\d{1,3}|K(?:[\\dA-Fa-f]{6}|\\d\\d[+-]\\d{3})|[A-Za-z])'
const HEADER_TEXT: Codec = {
  special: new RegExp(`${HEADER_CODE}|${EXCEL_TEXT.special.source}`, 'g'),
  decode: (sequence) => {
    if (!/^&amp;./.test(sequence)) return EXCEL_TEXT.decode(sequence)
    const code = sequence.slice('&amp;'.length)
    if (code === '&amp;') return '&'
    if (/^[LCR]$/i.test(code)) return '\n'
    // Page number, date, file name ...
    return /^[PNDTGZFA]$/i.test(code) ? ' ' : ''
  },
  encode: (text) => EXCEL_TEXT.encode(text.replaceAll('&', '&&')),
}

// ---------------------------------------------------------------------------
// Package
// ---------------------------------------------------------------------------

interface Relationship {
  type: string
  /** Part name without a leading slash, or the address if external. */
  target: string
  external: boolean
  id: string
}

/** What the parts of a package need to know about each other. */
interface PackageState {
  document: ContainerDocument
  removed: ReadonlySet<string>
  workbook: Workbook | null
  hasMacros: boolean
  /** Set when a tracked deletion covers only a part of a word. */
  splitWords: boolean
}

/** `family`: null accepts any Office document. */
async function openPackage(
  bytes: Uint8Array, host: FormatHost, family: Family | null, budget: InflateBudget = newInflateBudget(), nesting = 0,
): Promise<ContainerDocument> {
  const archive = ZipArchive.open(bytes, budget)
  const { mainPart, extension, family: actualFamily } = findMainPart(archive, family)

  const removed = new Set(archive.entries.map((entry) => entry.name.toLowerCase()).filter(isRemovedPart))
  for (const { type, target } of relationshipsOf(archive, '')) {
    if (type.endsWith('/metadata/thumbnail')) removed.add(target.toLowerCase())
  }

  const document = new ContainerDocument(archive, extension)
  const state: PackageState = {
    document,
    removed,
    workbook: actualFamily === 'excel' ? new Workbook(archive, mainPart, document) : null,
    hasMacros: archive.entries.some(({ name }) => /vbaProject\.bin$/i.test(name)),
    splitWords: false,
  }
  const notes = new PackageNotes()
  for (const entry of inReadingOrder(archive.entries, mainPart)) {
    if (removed.has(entry.name.toLowerCase())) {
      document.removeEntry(entry)
      if (/^_xmlsignatures\//i.test(entry.name)) notes.signature = true
    } else if (/\.(?:xml|rels|vml)$/i.test(entry.name)) {
      const part = readPart(entry)
      walkXml(part.source, NAMESPACES, new PartReader(part, entry.name, state))
      document.addPart(entry, part)
    } else if (EMBEDDABLE.test(entry.name)) {
      await embed(entry, document, notes, host, budget, nesting)
    } else {
      notes.count(entry.name)
    }
  }
  if (state.splitWords) {
    document.warnings.push(
      'Nachverfolgte Änderungen löschen einzelne Buchstaben eines Wortes. Teile eines Namens können dort stehen bleiben. ' +
      'Bitte die Änderungen zuerst in Word annehmen oder ablehnen.',
    )
  }
  document.warnings.push(...notes.warnings())
  return document.finish()
}

function findMainPart(archive: ZipArchive, family: Family | null): { mainPart: string; extension: string; family: Family } {
  const wrongType = new DocumentError(family
    ? `Die Datei enthält kein gültiges ${FAMILY_NAMES[family]}. Bitte prüfen, ob die Endung stimmt.`
    : 'Die Datei enthält kein gültiges Office-Dokument.')
  const mainPart = relationshipsOf(archive, '').find(({ type }) => type.endsWith('/officeDocument'))?.target
  const contentTypes = archive.get('[Content_Types].xml')
  if (!mainPart || !contentTypes || !archive.get(mainPart)) throw wrongType
  const { source } = readPart(contentTypes)
  const contentType =
    startTagsOf(source, 'Override').find(({ PartName }) => PartName?.toLowerCase() === `/${mainPart.toLowerCase()}`)?.ContentType ??
    startTagsOf(source, 'Default').find(({ Extension }) => `.${Extension?.toLowerCase()}` === extensionOf(mainPart))?.ContentType
  const type = MAIN_TYPES[(contentType ?? '').toLowerCase().replace(/^application\/|\+xml$/g, '')]
  if (!type || (family && type.family !== family)) throw wrongType
  return { mainPart, ...type }
}

/**
 * The preview picture shows page 1; a signature is broken by any change and
 * contains the name of the signer; [trash] is what Office has left of deleted parts.
 */
function isRemovedPart(lowerCaseName: string): boolean {
  return /^(?:docprops\/thumbnail\.|_xmlsignatures\/|\[trash\]\/)/.test(lowerCaseName)
}

const byNumberedName = new Intl.Collator('en', { numeric: true }).compare

/** Text that a reader sees first comes first. Tables follow the sheets, because their columns are named by header cells. */
function inReadingOrder(entries: readonly ZipEntry[], mainPart: string): ZipEntry[] {
  const rank = (name: string): number => {
    if (name.toLowerCase() === mainPart.toLowerCase()) return 0
    if (/\/sharedStrings\d*\.xml$/i.test(name)) return 1
    if (/\/(?:worksheets|slides)\/[^/]+\.xml$/i.test(name)) return 2
    if (/\.rels$|^docProps\/|^customXml\/|^\[Content_Types\]/i.test(name)) return 5
    return EMBEDDABLE.test(name) ? 4 : 3
  }
  return entries
    .filter(({ name }) => !name.endsWith('/'))
    .toSorted((a, b) => rank(a.name) - rank(b.name) || byNumberedName(a.name, b.name))
}

/** Attributes of all start tags with this local name. */
function startTagsOf(source: string, localName: string): Record<string, string | undefined>[] {
  const scanner = new MarkupScanner(source, false)
  const tags: Record<string, string | undefined>[] = []
  while (scanner.next()) {
    if (scanner.type !== 'open' || scanner.name.slice(scanner.name.indexOf(':') + 1) !== localName) continue
    const attributes = readAttributes(source, scanner.contentStart, scanner.contentEnd)
    tags.push(Object.fromEntries(attributes.map(({ name, start, end }) => [name, decodeRange(source, start, end, ATTRIBUTE)])))
  }
  return tags
}

/** `partName`: '' for the relationships of the package itself. */
function relationshipsOf(archive: ZipArchive, partName: string): Relationship[] {
  const slash = partName.lastIndexOf('/') + 1
  const entry = archive.get(`${partName.slice(0, slash)}_rels/${partName.slice(slash)}.rels`)
  if (!entry) return []
  return startTagsOf(readPart(entry).source, 'Relationship').map(({ Id = '', Type = '', Target = '', TargetMode }) => {
    const external = TargetMode === 'External'
    return { id: Id, type: Type, external, target: external ? Target : resolveTarget(partName, Target) }
  })
}

function resolveTarget(partName: string, target: string): string {
  const path = target.startsWith('/') ? [] : partName.split('/').slice(0, -1)
  for (const step of target.split('/')) {
    if (step === '..') path.pop()
    else if (step !== '' && step !== '.') path.push(step)
  }
  return path.join('/')
}

const OFFICE_FILE = /\.(?:docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|potx|potm|ppsx|ppsm|sldx|sldm)$/i
const EMBEDDABLE = /\.(?:docx|docm|dotx|dotm|xlsx|xlsm|xltx|xltm|pptx|pptm|potx|potm|ppsx|ppsm|sldx|sldm|odt|ods|odp|html|htm|rtf|txt)$/i

async function embed(
  entry: ZipEntry, document: ContainerDocument, notes: PackageNotes, host: FormatHost, budget: InflateBudget, nesting: number,
): Promise<void> {
  const fileName = entry.name.slice(entry.name.lastIndexOf('/') + 1)
  if (nesting >= MAX_NESTING) return notes.count(entry.name)
  try {
    const bytes = entry.read()
    const child = OFFICE_FILE.test(fileName)
      ? await openPackage(bytes, host, null, budget, nesting + 1)
      : await openDocument(fileName, bytes, host, budget)
    document.addChild(entry, child)
    document.warnings.push(...child.warnings.map((warning) => `Eingebettetes Dokument «${fileName}»: ${warning}`))
  } catch (error) {
    if (!(error instanceof DocumentError)) throw error
    document.warnings.push(`Das eingebettete Dokument «${fileName}» wurde unverändert übernommen – bitte auf Namen prüfen. ${error.message}`)
  }
}

// ---------------------------------------------------------------------------
// Workbook
// ---------------------------------------------------------------------------

interface CellPosition {
  row: number
  col: number
}

/** "C12" -> row 11, col 2; null if it is no cell reference. */
function parseCellReference(reference: string): CellPosition | null {
  const match = /^\$?([A-Z]{1,3})\$?(\d+)/i.exec(reference)
  if (!match) return null
  let col = 0
  for (const letter of match[1]!.toUpperCase()) col = col * 26 + letter.charCodeAt(0) - 64
  return { row: Number(match[2]) - 1, col: col - 1 }
}

const positionKey = ({ row, col }: CellPosition): string => `${row}:${col}`

class Workbook {
  /** In lower case. */
  readonly sheetNames = new Set<string>()
  /** Texts of the shared string table by index. */
  readonly strings: BlockDraft[] = []
  private readonly sheets = new Map<string, number>()
  private readonly tables = new Map<string, { sheet: number; start: CellPosition }>()
  /** Per sheet: header cells of its tables. */
  private readonly headers = new Map<number, Map<string, BlockDraft | null>>()

  constructor(archive: ZipArchive, mainPart: string, private readonly document: ContainerDocument) {
    const targets = new Map(relationshipsOf(archive, mainPart).map(({ id, target }) => [id, target]))
    const main = readPart(archive.get(mainPart)!)
    for (const attributes of startTagsOf(main.source, 'sheet')) {
      this.sheetNames.add((attributes.name ?? '').toLowerCase())
      const id = Object.entries(attributes).find(([name]) => name.endsWith(':id'))?.[1]
      const target = id === undefined ? undefined : targets.get(id)
      if (target) this.addSheet(archive, target)
    }
  }

  private addSheet(archive: ZipArchive, sheetPart: string): void {
    const sheet = this.document.nextTable()
    this.sheets.set(sheetPart.toLowerCase(), sheet)
    for (const { type, target } of relationshipsOf(archive, sheetPart)) {
      const entry = type.endsWith('/table') ? archive.get(target) : undefined
      const table = entry && startTagsOf(readPart(entry).source, 'table')[0]
      const start = parseCellReference(table?.ref ?? '')
      if (!table || !start || table.headerRowCount === '0') continue
      this.tables.set(target.toLowerCase(), { sheet, start })
      const last = parseCellReference(table.ref!.split(':')[1] ?? table.ref!) ?? start
      const headers = this.headers.get(sheet) ?? new Map<string, BlockDraft | null>()
      for (let col = start.col; col <= last.col; col++) headers.set(positionKey({ row: start.row, col }), null)
      this.headers.set(sheet, headers)
    }
  }

  sheetIndexOf(partName: string): number | undefined {
    return this.sheets.get(partName.toLowerCase())
  }

  noteCell(sheet: number, position: CellPosition, draft: BlockDraft): void {
    const headers = this.headers.get(sheet)
    const key = headers && positionKey(position)
    if (key && headers.has(key)) headers.set(key, draft)
  }

  headerOf(tablePart: string, column: number): BlockDraft | null {
    const table = this.tables.get(tablePart.toLowerCase())
    if (!table) return null
    const position = { row: table.start.row, col: table.start.col + column }
    return this.headers.get(table.sheet)?.get(positionKey(position)) ?? null
  }
}

const sanitizeExcelSheetName = (name: string, taken: ReadonlySet<string>): string => sanitizeSheetName(name, taken, 31)

/** 1 text constant, 2 quoted sheet, 3 sheet, 4 column of a table, 5 name of a table or range */
const FORMULA_TOKEN = new RegExp([
  '"((?:[^"]|"")*)"',
  "'((?:[^']|'')+)'!",
  "#(?:REF!|N/A|NAME\\?|VALUE!|DIV/0!|NUM!|NULL!)",
  '((?:\\[[^\\[\\]]+\\])?[\\p{L}\\p{N}_.\\\\?]+(?::[\\p{L}\\p{N}_.\\\\?]+)?|\\[[^\\[\\]]+\\](?=!))!',
  "\\[((?:[^\\[\\]']|'.)+)\\]",
  '([\\p{L}_\\\\][\\p{L}\\p{N}_.\\\\]*)(?![\\p{L}\\p{N}_.\\\\]*[(!])',
].join('|'), 'gu')

const CELL_LIKE = /^[A-Z]{1,3}\d*$/i

/** `[1]First:Last` -> `[1]`, `First`, `Last`. The workbook can also be a path such as `C:\\Folder\\[Book.xlsx]`. */
function splitReference(reference: string): { book: string; sheets: string[] } {
  const [, book = '', names = ''] = /^(.*\])?(.*)$/s.exec(reference)!
  return { book, sheets: names.split(':') }
}

/**
 * Applies the new sheet names; null if the reference does not change.
 * @param edited the reference after the edits, for workbooks and sheets that are not part of the document
 */
function renameSheetReference(reference: string, edited: string, renames: Renames['sheets']): string | null {
  const { book, sheets } = splitReference(reference)
  const { book: newBook, sheets: editedSheets } = splitReference(edited)
  const renamed = sheets.map((sheet, index) => renames.get(sheet.toLowerCase()) ?? editedSheets[index] ?? sheet)
  if (book === newBook && renamed.every((sheet, index) => sheet === sheets[index])) return null
  // `Sheet!A1:Sheet!B2` looks like a range of sheets that starts with "A1".
  if (sheets.length === 2 && parseCellReference(sheets[0]!)) return `${sheets[0]}:${quoteReference(newBook + renamed[1]!)}!`
  return `${quoteReference(newBook + renamed.join(':'))}!`
}

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

interface Paragraph {
  element: XmlElement
  visible: BlockDraft
  /** Deleted text or a field code. Kept apart so that it does not run into the visible text. */
  aside: { kind: 'deleted' | 'field'; draft: BlockDraft } | null
  /** Last text that was there before the tracked changes. */
  previous: { deleted: boolean; text: string } | null
  outer: Paragraph | null
}

interface Table {
  number: number
  row: number
  col: number
  inCell: boolean
  outer: Table | null
}

interface SheetCell extends CellPosition {
  type: string
}

class PartReader implements XmlVisitor {
  private paragraph: Paragraph | null = null
  private table: Table | null = null
  private deletions = 0
  private insertions = 0
  /** Block of an element that has a block of its own. */
  private single: { element: XmlElement; draft: BlockDraft } | null = null
  private sheetCell: SheetCell = { row: -1, col: -1, type: '' }
  private tableColumns = 0
  private threadedText: BlockDraft | null = null
  private readonly sheet: number | undefined
  /** XML of other programs: all texts and attributes count. */
  private readonly isForeign: boolean

  constructor(private readonly part: MarkupPart, private readonly partName: string, private readonly state: PackageState) {
    this.sheet = state.workbook?.sheetIndexOf(partName)
    this.isForeign = /^customXml\/item\d*\.xml$/i.test(partName)
  }

  open(element: XmlElement, attributes: () => MarkupAttribute[]): void {
    const { name } = element
    if (this.isForeign) return this.openForeign(attributes())

    const roles = attributeRolesOf(name)
    if (roles) {
      const found = attributes()
      for (const attribute of found) this.addAttribute(roles[attribute.name], attribute, name)
      this.readNames(name, found)
    }
    if (PARAGRAPHS.has(name)) this.openParagraph(element)

    switch (name) {
      case 'w:tbl': case 'a:tbl':
        this.table = { number: this.state.document.nextTable(), row: -1, col: -1, inCell: false, outer: this.table }
        break
      case 'w:tr': case 'a:tr':
        if (this.table) Object.assign(this.table, { row: this.table.row + 1, col: -1 })
        break
      case 'w:tc': case 'a:tc':
        // Counts cells instead of grid columns: in forms with merged cells the value is still the next one after its label.
        if (this.table) Object.assign(this.table, { col: this.table.col + 1, inCell: true })
        break
      case 'w:del': case 'w:moveFrom':
        this.deletions++
        break
      case 'w:ins': case 'w:moveTo':
        this.insertions++
        break
      case 'w:fldChar':
        if (this.paragraph) this.paragraph.aside = null
        break
      case 'w:style':
        this.addStyle(attributes())
        break
      case 'w:pStyle': case 'w:rStyle': case 'w:tblStyle': case 'w:basedOn': case 'w:next': case 'w:link':
      case 'w:styleLink': case 'w:numStyleLink': case 'w:clickAndTypeStyle': case 'w:defaultTableStyle': {
        const style = attributes().find((attribute) => attribute.name === 'w:val')
        if (style) this.followRename(style, 'styles')
        break
      }
      case 'w:name': case 'w:aliases': case 'w:default': case 'w:docPart': case 'w:lvlText': case 'w:bookmarkStart':
        this.addWordName(element, attributes())
        break
      case 'x:row':
        this.sheetCell = { row: Number(this.valueOf(attributes(), 'r') ?? this.sheetCell.row + 2) - 1, col: -1, type: '' }
        break
      case 'x:c': {
        const found = attributes()
        const position = parseCellReference(this.valueOf(found, 'r') ?? '') ?? { row: this.sheetCell.row, col: this.sheetCell.col + 1 }
        this.sheetCell = { ...position, type: this.valueOf(found, 't') ?? '' }
        break
      }
      case 'x15ac:absPath':
        // The folder where Excel has saved the file, with the name of the user.
        this.removeElement(element)
        break
      case 'tc:mention':
        this.addMention(attributes())
        break
      case 'rel:Relationship':
        this.addRelationship(element, attributes())
        break
      case 'ct:Override':
        if (this.state.removed.has((this.valueOf(attributes(), 'PartName') ?? '').slice(1).toLowerCase())) this.removeElement(element)
        break
    }
  }

  close(element: XmlElement, start: number, end: number): void {
    const { name } = element
    if (TEXT_ROLES[name] === 'empty') this.part.remove(element.end, start)
    if (element === this.paragraph?.element) this.paragraph = this.paragraph.outer
    else if (this.paragraph) this.addInlineElement(element, end)

    switch (name) {
      case 'w:tbl': case 'a:tbl':
        this.table = this.table?.outer ?? null
        break
      case 'w:tc': case 'a:tc':
        if (this.table) this.table.inCell = false
        break
      case 'w:del': case 'w:moveFrom':
        this.deletions--
        break
      case 'w:ins': case 'w:moveTo':
        this.insertions--
        break
    }
  }

  text(start: number, end: number, codec: Codec, parent: XmlElement | null): void {
    if (!parent) return
    const { name } = parent
    const role = this.isForeign ? 'meta' : TEXT_ROLES[name]
    const isExcel = codec === TEXT && name.startsWith('x:')
    const isFieldCode = codec === TEXT && (name === 'w:instrText' || name === 'w:delInstrText')
    const ownCodec = isExcel ? EXCEL_TEXT : isFieldCode ? TEXT_WITH_ADDRESSES : codec
    switch (role) {
      case undefined:
        if (this.paragraph?.element.name === 'div') this.paragraph.visible.add(splitAtoms(this.part.source, start, end, codec), codec)
        return
      case 'run':
        // Phonetic hints for Japanese are no text of their own.
        if (parent.parent?.name !== 'x:rPh') this.addRun(parent, splitAtoms(this.part.source, start, end, ownCodec), ownCodec)
        return
      case 'formula':
        return this.addFormula(start, end, ownCodec)
      case 'header':
        this.part.block('body', start, end, HEADER_TEXT)
        return
      case 'value':
        return this.addValue(parent, start, end, ownCodec)
      case 'empty':
        return
      default:
        if (name === 'c:v' && parent.parent?.parent?.name === 'c:numCache') return
        this.addSingle(parent, role, start, end, ownCodec)
    }
  }

  comment(start: number, end: number): void {
    this.part.block('meta', start, end, TEXT)
  }

  // -------------------------------------------------------------------------
  // Paragraphs
  // -------------------------------------------------------------------------

  private openParagraph(element: XmlElement): void {
    const isCellText = element.name === 'x:is' && this.sheet !== undefined
    const visible = this.part.draft('body', isCellText ? this.cellOf(this.sheetCell) : this.currentTableCell())
    if (element.name === 'x:si') this.state.workbook?.strings.push(visible)
    if (isCellText) this.state.workbook!.noteCell(this.sheet!, this.sheetCell, visible)
    this.paragraph = { element, visible, aside: null, previous: null, outer: this.paragraph }
  }

  private currentTableCell(): Block['cell'] {
    if (!this.table?.inCell) return undefined
    const { number, row, col } = this.table
    return { table: number, row, col }
  }

  private cellOf({ row, col }: CellPosition): Block['cell'] {
    return { table: this.sheet!, row, col }
  }

  private addRun(parent: XmlElement, atoms: Atom[], codec: Codec): void {
    const { paragraph } = this
    // DrawingML keeps white space and does not know xml:space.
    const holder = parent.name === 'a:t' ? undefined : parent
    if (!paragraph) {
      this.part.draft('body').add(atoms, codec, holder)
      return
    }
    if (parent.name === 'w:instrText' || parent.name === 'w:delInstrText') {
      this.aside(paragraph, 'field').add(atoms, codec, holder)
      return
    }
    const deleted = this.deletions > 0 || parent.name === 'w:delText'
    this.noticeSplitWord(paragraph, deleted, textOfAtoms(atoms))
    this.runDraft(paragraph, deleted).add(atoms, codec, holder)
  }

  private runDraft(paragraph: Paragraph, deleted: boolean): BlockDraft {
    if (deleted) return this.aside(paragraph, 'deleted')
    paragraph.aside = null
    return paragraph.visible
  }

  private aside(paragraph: Paragraph, kind: 'deleted' | 'field'): BlockDraft {
    if (paragraph.aside?.kind !== kind) {
      paragraph.aside = { kind, draft: this.part.draft(kind === 'field' ? 'meta' : 'body', paragraph.visible.cell) }
    }
    return paragraph.aside.draft
  }

  private noticeSplitWord(paragraph: Paragraph, deleted: boolean, text: string): void {
    if (this.insertions > 0) return
    const { previous } = paragraph
    if (previous && previous.deleted !== deleted && /\p{L}$/u.test(previous.text) && /^\p{L}/u.test(text)) this.state.splitWords = true
    if (text) paragraph.previous = { deleted, text }
  }

  private addInlineElement(element: XmlElement, end: number): void {
    const paragraph = this.paragraph!
    const deleted = this.deletions > 0
    const { name, rawName, parent, start } = element
    if (name === 'w:noBreakHyphen' || name === 'w:softHyphen') {
      const text = name === 'w:softHyphen' ? '\u00AD' : '-'
      // Can be replaced like text, or a double-barrelled name would leave its hyphen behind.
      this.runDraft(paragraph, deleted).add([{ text, start, end }], textElementCodec(rawName.replace(/[^:]*$/, 't')))
      return
    }
    const character = name === 'w:tab' && parent?.name === 'w:r' ? '\t' : INLINE_CHARACTERS[name]
    if (character === undefined) return
    this.runDraft(paragraph, deleted).addFixed(character)
    paragraph.previous = null
  }

  // -------------------------------------------------------------------------
  // Attributes and single texts
  // -------------------------------------------------------------------------

  private valueOf(attributes: readonly MarkupAttribute[], name: string): string | undefined {
    const attribute = attributes.find((candidate) => candidate.name === name)
    return attribute && decodeRange(this.part.source, attribute.start, attribute.end, ATTRIBUTE)
  }

  private addAttribute(role: AttributeRole | undefined, attribute: MarkupAttribute, elementName: string): void {
    const { name, start, end } = attribute
    if (role === undefined) return
    if (role === 'copy') return this.part.removeIfEdited(attribute)
    // The id of an old drawing is its name, or a number such as _x0000_s1026.
    if (name === 'id' && this.part.source.startsWith('_x0000_', start)) return
    const codec = /^x\d*:/.test(elementName) ? EXCEL_ATTRIBUTE : ATTRIBUTE
    if (role === 'formula') this.addFormula(start, end, codec)
    else if (role === 'url') this.part.block('meta', start, end, URL_ATTRIBUTE)
    else this.part.block(role, start, end, codec)
  }

  private openForeign(attributes: readonly MarkupAttribute[]): void {
    for (const { name, start, end } of attributes) {
      if (!/^(?:xmlns|xsi:)/.test(name)) this.part.block('meta', start, end, ATTRIBUTE)
    }
  }

  private addSingle(parent: XmlElement, kind: BlockKind, start: number, end: number, codec: Codec, cell?: Block['cell']): BlockDraft {
    if (this.single?.element !== parent) this.single = { element: parent, draft: this.part.draft(kind, cell) }
    const { draft } = this.single
    draft.add(splitAtoms(this.part.source, start, end, codec), codec)
    if (parent.name === 'tc:text') this.threadedText = draft
    return draft
  }

  /** `w:val` of elements that hold a free text only in certain places. */
  private addWordName({ name, parent }: XmlElement, attributes: readonly MarkupAttribute[]): void {
    const attribute = attributes.find((candidate) => candidate.name === (name === 'w:bookmarkStart' ? 'w:name' : 'w:val'))
    if (!attribute) return
    const { source } = this.part
    const isFreeText = (): boolean => {
      switch (name) {
        case 'w:name': case 'w:aliases':
          return parent?.name === 'w:style'
            ? /customStyle="(?:1|true|on)"/.test(source.slice(parent.start, parent.end))
            : parent?.name === 'w:ffData' || parent?.name === 'w:docPartPr' || parent?.name === 'w:category'
        case 'w:default': return parent?.name === 'w:textInput'
        case 'w:docPart': return parent?.name === 'w:placeholder'
        // Word itself creates bookmarks such as _Toc123456, but also _Bericht_Hans_Müller for a link to this heading.
        case 'w:bookmarkStart': return !/^_(?:[A-Za-z]{3,4}_?\d+|GoBack|PictureBullets)$/.test(source.slice(attribute.start, attribute.end))
        default: return /\p{L}{3}/u.test(source.slice(attribute.start, attribute.end))
      }
    }
    if (isFreeText()) this.part.block('meta', attribute.start, attribute.end, ATTRIBUTE)
  }

  /** The id of a built-in style cannot be a name. */
  private addStyle(attributes: readonly MarkupAttribute[]): void {
    const id = attributes.find(({ name }) => name === 'w:styleId')
    if (id && /^(?:1|true|on)$/.test(this.valueOf(attributes, 'w:customStyle') ?? '')) this.addNamed(id, 'styles', sanitizeIdentifier)
  }

  private addRelationship(element: XmlElement, attributes: readonly MarkupAttribute[]): void {
    const target = attributes.find(({ name }) => name === 'Target')
    if (!target) return
    if (this.valueOf(attributes, 'TargetMode') === 'External') {
      if (this.valueOf(attributes, 'Type')?.endsWith('/attachedTemplate')) this.part.fileNameBlock(target)
      else this.part.block('meta', target.start, target.end, URL_ATTRIBUTE)
      return
    }
    const owner = this.partName.replace(/_rels\/([^/]*)\.rels$/i, '$1')
    const path = resolveTarget(owner, this.valueOf(attributes, 'Target')!).toLowerCase()
    if (this.state.removed.has(path)) this.removeElement(element)
  }

  private removeElement(element: XmlElement): void {
    const closing = element.selfClosing ? element.end : this.part.source.indexOf('>', element.end) + 1
    this.part.remove(element.start, closing)
  }

  // -------------------------------------------------------------------------
  // Excel
  // -------------------------------------------------------------------------

  private addValue(parent: XmlElement, start: number, end: number, codec: Codec): void {
    const { workbook } = this.state
    if (this.sheet === undefined || !workbook) {
      // Copies of cells in links to other workbooks.
      this.addSingle(parent, 'meta', start, end, codec)
      return
    }
    const { type } = this.sheetCell
    if (type === 'str') {
      const draft = this.addSingle(parent, 'body', start, end, codec, this.cellOf(this.sheetCell))
      workbook.noteCell(this.sheet, this.sheetCell, draft)
    } else if (type === 's') {
      const draft = workbook.strings[Number(this.part.source.slice(start, end))]
      if (!draft) return
      draft.cell ??= this.cellOf(this.sheetCell)
      workbook.noteCell(this.sheet, this.sheetCell, draft)
    }
  }

  /** Names that other parts refer to, and the attributes that refer to them. */
  private readNames(elementName: string, attributes: readonly MarkupAttribute[]): void {
    const find = (name: string): MarkupAttribute | undefined => attributes.find((attribute) => attribute.name === name)
    const name = find('name')
    switch (elementName) {
      case 'x:sheet':
        if (name) this.addNamed(name, 'sheets', sanitizeExcelSheetName)
        break
      case 'x:sheetName': {
        const value = find('val')
        if (value) this.addNamed(value, 'sheets', sanitizeExcelSheetName)
        break
      }
      case 'x:definedName':
        // Excel's own names, e.g. _xlnm.Print_Area.
        if (name && !this.part.source.startsWith('_xlnm', name.start)) this.addNamed(name, 'identifiers', sanitizeIdentifier)
        break
      case 'x:table': {
        const displayName = find('displayName')
        if (displayName) this.addNamed(displayName, 'identifiers', sanitizeIdentifier)
        if (name) this.addNamed(name, 'identifiers', sanitizeIdentifier)
        break
      }
      case 'x:tableColumn':
        if (name) this.addTableColumn(name)
        break
      case 'x14:slicerCacheDefinition': case 'x15:timelineCacheDefinition':
        if (name) this.followRename(name, 'identifiers')
        break
      case 'x14:slicer': case 'x15:timeline': {
        const cache = find('cache')
        if (cache) this.followRename(cache, 'identifiers')
        break
      }
      case 'x:sheetPr': {
        // Macros are stored under this name, which they would not find again.
        const codeName = find('codeName')
        if (codeName && !this.state.hasMacros) this.part.block('technical', codeName.start, codeName.end, EXCEL_ATTRIBUTE)
        break
      }
      case 'x:worksheetSource': case 'x:dataRef': {
        const sheet = find('sheet')
        if (sheet) this.followRename(sheet, 'sheets')
        if (name) this.followRename(name, 'identifiers')
        break
      }
    }
  }

  private addNamed(attribute: MarkupAttribute, scope: keyof Renames, sanitize: (name: string, taken: ReadonlySet<string>) => string): void {
    const draft = this.part.detachedBlock(scope === 'styles' ? 'technical' : 'meta', attribute.start, attribute.end, EXCEL_ATTRIBUTE)
    this.state.document.named.push({ scope, draft, sanitize })
    this.followRename(attribute, scope)
  }

  /** Excel repairs the file if the name of a column differs from its header cell. */
  private addTableColumn(attribute: MarkupAttribute): void {
    const header = this.state.workbook?.headerOf(this.partName, this.tableColumns++)
    const columnName = decodeRange(this.part.source, attribute.start, attribute.end, EXCEL_ATTRIBUTE)
    if (header?.text !== columnName) return this.addNamed(attribute, 'columns', (name) => name)
    this.state.document.named.push({ scope: 'columns', draft: header, sanitize: (name) => name })
    this.followRename(attribute, 'columns')
  }

  private followRename({ start, end }: MarkupAttribute, scope: keyof Renames): void {
    const key = decodeRange(this.part.source, start, end, EXCEL_ATTRIBUTE).toLowerCase()
    this.part.rewrite(start, end, ({ renames }) => {
      const renamed = renames[scope].get(key)
      return renamed === undefined ? null : EXCEL_ATTRIBUTE.encode(renamed).replaceAll('&#10;', '_x000a_')
    })
  }

  private addFormula(start: number, end: number, codec: Codec): void {
    readFormula(this.part, start, end, codec, FORMULA_TOKEN, ([, , quotedSheet, sheet, column, identifier], draftOf) => {
      if (column !== undefined) return ({ renames }) => renameColumn(column, renames.columns)
      if (identifier !== undefined) {
        // Most formulas consist of nothing but cells.
        return CELL_LIKE.test(identifier) ? null : ({ renames }) => renames.identifiers.get(identifier.toLowerCase())
      }
      const written = quotedSheet ?? sheet
      if (written === undefined) return null
      const reference = unquoteReference(written)
      if (this.isOwnSheet(reference)) return ({ renames }) => renameSheetReference(reference, reference, renames.sheets)
      const draft = draftOf(written)
      return ({ renames, editsOf }) => (
        renameSheetReference(reference, unquoteReference(applyEdits(draft.text, editsOf(draft))), renames.sheets)
      )
    })
  }

  /** The sheets of linked workbooks, `[1]Sheet`, are listed in the document as well. */
  private isOwnSheet(reference: string): boolean {
    const { book, sheets } = splitReference(reference)
    const names = this.state.workbook?.sheetNames
    return names !== undefined && (/^\[\d+\]$/.test(book) || (book === '' && names.has(sheets.at(-1)!.toLowerCase())))
  }

  /** The position of an "@name" in a threaded comment moves with the text. */
  private addMention(attributes: readonly MarkupAttribute[]): void {
    const draft = this.threadedText
    const from = Number(this.valueOf(attributes, 'startIndex'))
    const to = from + Number(this.valueOf(attributes, 'length'))
    if (!draft || Number.isNaN(to)) return
    for (const { name, start, end } of attributes) {
      if (name !== 'startIndex' && name !== 'length') continue
      this.part.rewrite(start, end, ({ editsOf }) => {
        const shift = (offset: number): number =>
          editsOf(draft).reduce((sum, edit) => (edit.end <= offset ? sum + edit.text.length - (edit.end - edit.start) : sum), offset)
        return String(name === 'startIndex' ? shift(from) : shift(to) - shift(from))
      })
    }
  }
}

/** Column references escape some characters with an apostrophe; "@" means the row of the formula. */
function renameColumn(reference: string, columns: Renames['columns']): string | null {
  const [, thisRow = '', escaped = ''] = /^(@?)(.*)$/s.exec(reference)!
  const renamed = columns.get(escaped.replace(/'(.)/gs, '$1').toLowerCase())
  return renamed === undefined ? null : `[${thisRow}${renamed.replace(/['#@[\]]/g, "'$&")}]`
}

/** Source of an element that stands for one character; other text needs a text element in its place. */
function textElementCodec(rawTextName: string): Codec {
  return {
    special: TEXT.special,
    decode: TEXT.decode,
    encode: (text) => (text ? `<${rawTextName} xml:space="preserve">${TEXT.encode(text)}</${rawTextName}>` : ''),
  }
}

// ---------------------------------------------------------------------------
// New documents
// ---------------------------------------------------------------------------

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'

/** Minimal Word document. Tabs, line breaks, page breaks (\f) and optional hyphens inside a paragraph are kept. */
export function createDocx(paragraphs: string[]): Uint8Array {
  const body = paragraphs.map((paragraph) => `<w:p>${paragraph ? `<w:r>${runContent(paragraph)}</w:r>` : ''}</w:p>`).join('')
  const parts: Record<string, string> = {
    '[Content_Types].xml':
      `<Types xmlns="${TRANSITIONAL}package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
    '_rels/.rels':
      `<Relationships xmlns="${TRANSITIONAL}package/2006/relationships">` +
      `<Relationship Id="rId1" Type="${TRANSITIONAL}officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      '</Relationships>',
    'word/document.xml':
      `<w:document xmlns:w="${TRANSITIONAL}wordprocessingml/2006/main"><w:body>${body}` +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
      '<w:pgMar w:top="1417" w:right="1417" w:bottom="1134" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
      '</w:body></w:document>',
  }
  return createZip(Object.entries(parts).map(([name, xml]) => ({ name, bytes: Buffer.from(XML_DECLARATION + xml, 'utf8') })))
}

function runContent(text: string): string {
  return text.replace(/\r\n?/g, '\n').split(/([\t\n\v\f\u00AD])/).map((piece) => {
    if (piece === '\t') return '<w:tab/>'
    if (piece === '\u00AD') return '<w:softHyphen/>'
    if (piece === '\n' || piece === '\v') return '<w:br/>'
    if (piece === '\f') return '<w:br w:type="page"/>'
    // XML does not allow the other control characters.
    const allowed = piece.replace(/[\x00-\x1f￾￿]/g, '')
    return allowed && `<w:t xml:space="preserve">${TEXT.encode(allowed)}</w:t>`
  }).join('')
}
