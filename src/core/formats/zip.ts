import { deflateSync, inflateSync } from 'fflate/browser'
import { DocumentError } from '../types'

/**
 * Reads and writes ZIP containers. The compression is done by fflate, the
 * directory is handled here because fflate cannot copy an entry without
 * recompressing it: entries that do not change keep their compressed bytes.
 */

const LOCAL_HEADER = 0x04034b50
const CENTRAL_HEADER = 0x02014b50
const END_OF_DIRECTORY = 0x06054b50
const ZIP64_END_OF_DIRECTORY = 0x06064b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_EXTRA = 0x0001
const OLE_MAGIC = [0xd0, 0xcf, 0x11, 0xe0]

const FLAG_ENCRYPTED = 0x0001
const FLAG_DATA_DESCRIPTOR = 0x0008
const FLAG_UTF8 = 0x0800
const STORED = 0
const DEFLATED = 8

/** Far above any real document, far below what a zip bomb unpacks to. */
const MAX_INFLATED_BYTES = 400 * 1024 * 1024

const DAMAGED = 'Die Datei ist beschädigt und kann nicht gelesen werden. Bitte im Originalprogramm öffnen, neu speichern und nochmals versuchen.'
const PASSWORD = 'Die Datei ist mit einem Passwort geschützt. Bitte das Passwort im Originalprogramm entfernen und die Datei nochmals speichern.'
const PASSWORD_OR_LEGACY = 'Die Datei ist mit einem Passwort geschützt oder hat ein altes Office-Format mit falscher Endung. Bitte im Originalprogramm öffnen und ohne Passwort neu speichern.'
const TOO_LARGE = 'Die Datei ist entpackt zu gross und kann nicht verarbeitet werden.'

/** Shared by a container and the containers inside it, so nesting does not multiply the limit. */
export interface InflateBudget {
  remaining: number
}

export function newInflateBudget(): InflateBudget {
  return { remaining: MAX_INFLATED_BYTES }
}

export function passwordError(): DocumentError {
  return new DocumentError(PASSWORD)
}

interface EntryFields {
  nameBytes: Uint8Array
  versionMadeBy: number
  versionNeeded: number
  flags: number
  method: number
  time: number
  date: number
  crc: number
  size: number
  internalAttributes: number
  externalAttributes: number
  /** Position of the local header; tells the physical order. */
  offset: number
  compressed: Uint8Array
}

export class ZipEntry {
  /** With forward slashes and without a leading slash. */
  readonly name: string

  constructor(readonly fields: EntryFields, private readonly budget: InflateBudget) {
    this.name = decodeName(fields).replaceAll('\\', '/').replace(/^\/+/, '')
  }

  read(): Uint8Array {
    const { compressed, method, size, crc, flags } = this.fields
    if (flags & FLAG_ENCRYPTED) throw passwordError()
    if (method !== STORED && method !== DEFLATED) throw new DocumentError(DAMAGED)
    if (size > this.budget.remaining) throw new DocumentError(TOO_LARGE)
    this.budget.remaining -= size
    let bytes: Uint8Array
    try {
      // The fixed output buffer keeps an entry with a wrong size from growing without limit.
      bytes = method === STORED ? compressed : inflateSync(compressed, { out: new Uint8Array(size) })
    } catch {
      throw new DocumentError(DAMAGED)
    }
    if (bytes.length !== size || crc32(bytes) !== crc) throw new DocumentError(DAMAGED)
    return bytes
  }
}

export class ZipArchive {
  private readonly byName = new Map<string, ZipEntry>()

  /** `hasNotes`: there are comments or extra fields, which no reader of documents would show. */
  private constructor(private readonly bytes: Uint8Array, readonly entries: readonly ZipEntry[], private readonly hasNotes: boolean) {
    for (const entry of entries) this.byName.set(entry.name.toLowerCase(), entry)
  }

  static open(bytes: Uint8Array, budget: InflateBudget): ZipArchive {
    if (OLE_MAGIC.every((byte, index) => bytes[index] === byte)) {
      const marker = Buffer.from('EncryptedPackage', 'utf16le')
      const encrypted = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).includes(marker)
      throw new DocumentError(encrypted ? PASSWORD : PASSWORD_OR_LEGACY)
    }
    if (bytes.length === 0) throw new DocumentError('Die Datei ist leer.')
    try {
      const { entries, hasNotes } = readDirectory(bytes)
      return new ZipArchive(bytes, entries.map((fields) => new ZipEntry(fields, budget)), hasNotes)
    } catch (error) {
      // Reading behind the end of the file is how a truncated file shows itself.
      if (error instanceof RangeError) throw new DocumentError(DAMAGED)
      throw error
    }
  }

  /** Part names of Office files are not case-sensitive. */
  get(name: string): ZipEntry | undefined {
    return this.byName.get(name.toLowerCase())
  }

  /**
   * Returns the container with some entries replaced, or removed if the new content is null.
   * Comments and extra fields are left out: they can hold names, e.g. the earlier name of an entry.
   */
  rewrite(changes: ReadonlyMap<ZipEntry, Uint8Array | null>): Uint8Array {
    if (changes.size === 0 && !this.hasNotes) return this.bytes
    const kept: EntryFields[] = []
    for (const entry of this.entries) {
      const content = changes.get(entry)
      if (content === null) continue
      kept.push(content === undefined ? entry.fields : withContent(entry.fields, content))
    }
    return writeContainer(kept)
  }
}

export function createZip(files: readonly { name: string; bytes: Uint8Array }[]): Uint8Array {
  return writeContainer(files.map(({ name, bytes }, index) => withContent({
    nameBytes: Buffer.from(name, 'utf8'),
    versionMadeBy: 20,
    versionNeeded: 20,
    flags: FLAG_UTF8,
    method: DEFLATED,
    time: 0,
    // 1 January 1980, the first date a ZIP file can express.
    date: 0x21,
    crc: 0,
    size: 0,
    internalAttributes: 0,
    externalAttributes: 0,
    offset: index,
    compressed: new Uint8Array(0),
  }, bytes)))
}

function withContent(fields: EntryFields, content: Uint8Array): EntryFields {
  return {
    ...fields,
    crc: crc32(content),
    size: content.length,
    compressed: fields.method === STORED ? content : deflateSync(content, { level: 6 }),
  }
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

function readDirectory(bytes: Uint8Array): { entries: EntryFields[]; hasNotes: boolean } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const end = findEndOfDirectory(view)
  if (end < 0) throw new DocumentError(DAMAGED)

  let count = view.getUint16(end + 10, true)
  let directorySize = view.getUint32(end + 12, true)
  let directoryOffset = view.getUint32(end + 16, true)
  let directoryEnd = end
  if (end >= 20 && view.getUint32(end - 20, true) === ZIP64_LOCATOR) {
    const record = readUint64(view, end - 20 + 8)
    if (view.getUint32(record, true) !== ZIP64_END_OF_DIRECTORY) throw new DocumentError(DAMAGED)
    count = readUint64(view, record + 32)
    directorySize = readUint64(view, record + 40)
    directoryOffset = readUint64(view, record + 48)
    directoryEnd = record
  }
  // Offsets are too small by this amount if something was put in front of the container.
  const shift = directoryEnd - directorySize - directoryOffset

  const entries: EntryFields[] = []
  let hasNotes = view.getUint16(end + 20, true) > 0
  let position = directoryOffset + shift
  for (let i = 0; i < count; i++) {
    if (view.getUint32(position, true) !== CENTRAL_HEADER) throw new DocumentError(DAMAGED)
    const nameLength = view.getUint16(position + 28, true)
    const extraLength = view.getUint16(position + 30, true)
    const commentLength = view.getUint16(position + 32, true)
    const nameStart = position + 46
    const extraStart = nameStart + nameLength
    const commentStart = extraStart + extraLength
    const extra = bytes.subarray(extraStart, commentStart)
    const [size, compressedSize, headerOffset] = resolveZip64(extra, [
      view.getUint32(position + 24, true),
      view.getUint32(position + 20, true),
      view.getUint32(position + 42, true),
    ])

    const local = headerOffset + shift
    if (view.getUint32(local, true) !== LOCAL_HEADER) throw new DocumentError(DAMAGED)
    const localExtraStart = local + 30 + view.getUint16(local + 26, true)
    const dataStart = localExtraStart + view.getUint16(local + 28, true)
    if (dataStart + compressedSize > bytes.length) throw new DocumentError(DAMAGED)
    hasNotes ||= commentLength > 0 || extraLength > 0 || dataStart > localExtraStart

    entries.push({
      nameBytes: bytes.subarray(nameStart, extraStart),
      versionMadeBy: view.getUint16(position + 4, true),
      versionNeeded: view.getUint16(position + 6, true),
      flags: view.getUint16(position + 8, true),
      method: view.getUint16(position + 10, true),
      time: view.getUint16(position + 12, true),
      date: view.getUint16(position + 14, true),
      crc: view.getUint32(position + 16, true),
      size,
      internalAttributes: view.getUint16(position + 36, true),
      externalAttributes: view.getUint32(position + 38, true),
      offset: headerOffset,
      compressed: bytes.subarray(dataStart, dataStart + compressedSize),
    })
    position = commentStart + commentLength
  }
  return { entries, hasNotes }
}

function findEndOfDirectory(view: DataView): number {
  const lowest = Math.max(0, view.byteLength - 22 - 0xffff)
  for (let position = view.byteLength - 22; position >= lowest; position--) {
    if (view.getUint32(position, true) === END_OF_DIRECTORY) return position
  }
  return -1
}

function readUint64(view: DataView, position: number): number {
  return Number(view.getBigUint64(position, true))
}

/** Values that do not fit into 32 bits are 0xffffffff and follow, in this order, in an extra field. */
function resolveZip64(extra: Uint8Array, values: [number, number, number]): [number, number, number] {
  if (!values.includes(0xffffffff)) return values
  const field = extraFields(extra).find(({ id }) => id === ZIP64_EXTRA)
  if (!field) return values
  const view = new DataView(field.data.buffer, field.data.byteOffset, field.data.byteLength)
  let position = 0
  return values.map((value) => {
    if (value !== 0xffffffff) return value
    position += 8
    return readUint64(view, position - 8)
  }) as [number, number, number]
}

function extraFields(extra: Uint8Array): { id: number; data: Uint8Array }[] {
  const fields = []
  let position = 0
  while (position + 4 <= extra.length) {
    const length = extra[position + 2]! | (extra[position + 3]! << 8)
    const end = Math.min(position + 4 + length, extra.length)
    fields.push({
      id: extra[position]! | (extra[position + 1]! << 8),
      data: extra.subarray(position + 4, end),
    })
    position = end
  }
  return fields
}

function decodeName({ nameBytes }: EntryFields): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(nameBytes)
  } catch {
    return Buffer.from(nameBytes).toString('latin1')
  }
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function writeContainer(entries: readonly EntryFields[]): Uint8Array {
  const offsets = new Map<EntryFields, number>()
  let length = 22
  for (const entry of entries) {
    length += 30 + 46 + 2 * entry.nameBytes.length + entry.compressed.length
  }
  const bytes = new Uint8Array(length)
  const view = new DataView(bytes.buffer)
  let position = 0
  const append = (content: Uint8Array): void => {
    bytes.set(content, position)
    position += content.length
  }

  for (const entry of entries.toSorted((a, b) => a.offset - b.offset)) {
    offsets.set(entry, position)
    view.setUint32(position, LOCAL_HEADER, true)
    view.setUint16(position + 4, entry.versionNeeded, true)
    writeSharedFields(view, position + 6, entry)
    position += 30
    append(entry.nameBytes)
    append(entry.compressed)
  }

  const directoryStart = position
  for (const entry of entries) {
    view.setUint32(position, CENTRAL_HEADER, true)
    view.setUint16(position + 4, entry.versionMadeBy, true)
    view.setUint16(position + 6, entry.versionNeeded, true)
    writeSharedFields(view, position + 8, entry)
    view.setUint16(position + 36, entry.internalAttributes, true)
    view.setUint32(position + 38, entry.externalAttributes, true)
    view.setUint32(position + 42, offsets.get(entry)!, true)
    position += 46
    append(entry.nameBytes)
  }

  view.setUint32(position, END_OF_DIRECTORY, true)
  view.setUint16(position + 8, entries.length, true)
  view.setUint16(position + 10, entries.length, true)
  view.setUint32(position + 12, position - directoryStart, true)
  view.setUint32(position + 16, directoryStart, true)
  return bytes
}

/** The fields from the flags to the name length are laid out alike in both headers. */
function writeSharedFields(view: DataView, position: number, entry: EntryFields): void {
  view.setUint16(position, entry.flags & ~FLAG_DATA_DESCRIPTOR, true)
  view.setUint16(position + 2, entry.method, true)
  view.setUint16(position + 4, entry.time, true)
  view.setUint16(position + 6, entry.date, true)
  view.setUint32(position + 8, entry.crc, true)
  view.setUint32(position + 12, entry.compressed.length, true)
  view.setUint32(position + 16, entry.size, true)
  view.setUint16(position + 20, entry.nameBytes.length, true)
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1
  return value
})

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
