import dns from 'node:dns'
import dgram from 'node:dgram'
import http from 'node:http'
import https from 'node:https'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Person } from '../src/core/types'
import { ARGUMENT_CHECKS } from '../src/main/validate'
import { AbortError, deserializeError, serializeError, UserError } from '../src/shared/errors'
import { blockNodeNetwork } from '../src/shared/no-network'

const person: Person = {
  id: 'p1',
  first: 'Anna',
  last: 'Müller',
  gender: 'f',
  fakeFirst: 'Lea',
  fakeLast: 'Keller',
  enabled: true,
  confidence: 'high',
  reasons: ['Anrede «Frau»'],
  count: 2,
  variants: [{ text: 'Mülller', part: 'Müller', count: 1, enabled: true, manual: true }],
  occurrences: [{ file: 'a.docx', before: 'Frau ', match: 'Müller', after: ' ist' }],
}
const file = { path: resolve('a.docx'), relative: 'innen/a.docx', size: 12 }

describe('arguments from the window', () => {
  it('lets valid requests through unchanged', () => {
    const request = { files: [file], persons: [person], projectId: 'a-1' }
    const folders = { anonymized: resolve('A'), restored: resolve('Z') }
    expect(ARGUMENT_CHECKS.anonymize([request])).toEqual([request])
    expect(ARGUMENT_CHECKS.scan([[file], 'a-1'])).toEqual([[file], 'a-1'])
    expect(ARGUMENT_CHECKS.expand([[file.path], 'restore'])).toEqual([[file.path], 'restore'])
    expect(ARGUMENT_CHECKS.createProject([{ title: 'Fall 1', baseFolders: folders }])).toEqual([{ title: 'Fall 1', baseFolders: folders }])
    expect(ARGUMENT_CHECKS.relocateProject(['a-1', folders])).toEqual(['a-1', folders])
    expect(ARGUMENT_CHECKS.setBaseFolders([folders])).toEqual([folders])
    expect(ARGUMENT_CHECKS.cancel([])).toEqual([])
  })

  it('drops unknown properties and additional arguments', () => {
    expect(ARGUMENT_CHECKS.review([[{ ...person, extra: 1 }], 'mehr'])).toEqual([[person]])
  })

  it.each([
    ['getProject', ['../never']],
    ['getProject', ['A1']],
    ['getProject', [7]],
    ['deleteProject', []],
    ['renameProject', ['a-1', null]],
    ['expand', ['/a', 'anonymize']],
    ['expand', [[1], 'anonymize']],
    ['expand', [[file.path], 'delete']],
    ['expand', [[file.path]]],
    ['createProject', [{ title: 'Fall 1' }]],
    ['createProject', [{ title: 1, baseFolders: { anonymized: file.path, restored: file.path } }]],
    ['relocateProject', ['../x', { anonymized: file.path, restored: file.path }]],
    ['relocateProject', ['a-1', { anonymized: file.path, restored: 'innen' }]],
    ['setBaseFolders', [{ anonymized: file.path }]],
    ['setBaseFolders', [null]],
    ['anonymize', [{ files: [file], persons: [person], projectId: null }]],
    ['reveal', ['innen/a.docx']],
    ['reveal', [`${file.path}\0`]],
    ['scan', [[], 'a-1']],
    ['scan', [[{ ...file, relative: '../a.docx' }], 'a-1']],
    ['scan', [[{ ...file, relative: 'innen\\..\\..\\a.docx' }], 'a-1']],
    ['scan', [[{ ...file, relative: file.path }], 'a-1']],
    ['scan', [[{ ...file, path: 'a.docx' }], 'a-1']],
    ['scan', [[{ ...file, size: -1 }], 'a-1']],
    ['scan', [[file], null]],
    ['review', [[{ ...person, gender: 'x' }]]],
    ['review', [[{ ...person, variants: [{}] }]]],
    ['restore', [{ paths: [], projectId: null }]],
    ['restore', [null]],
    ['setUnusedReview', ['ja']],
  ] as const)('refuses %s(%j)', (method, args) => {
    expect(() => ARGUMENT_CHECKS[method](args)).toThrow('Ungültige Anfrage.')
  })
})

describe('errors on their way to the window', () => {
  it('keeps German messages and translates system errors', () => {
    const missing = Object.assign(new Error("ENOENT: no such file, open 'C:/x'"), { code: 'ENOENT' })
    expect(serializeError(new UserError('Bitte warten.'))).toEqual({ name: 'UserError', message: 'Bitte warten.' })
    expect(serializeError(missing).message).toBe('Die Datei oder der Ordner wurde nicht gefunden.')
    expect(serializeError(new TypeError('x is undefined')).message).toBe('Unerwarteter Fehler: x is undefined')
    expect(serializeError(new DOMException('This operation was aborted', 'AbortError')).message).toBe('Abgebrochen')
    expect(serializeError('text').message).toBe('Unerwarteter Fehler.')
  })

  it('does not change them when they cross a second boundary', () => {
    for (const error of [new AbortError(), new TypeError('x')]) {
      const once = serializeError(error)
      expect(serializeError(deserializeError(once))).toEqual(once)
    }
  })
})

describe('network of Node', () => {
  let server: http.Server
  let port: number
  let requests = 0

  beforeAll(async () => {
    server = http.createServer((_request, response) => {
      requests++
      response.end('da')
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    port = (server.address() as AddressInfo).port
    // Proves that the server would answer.
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('da')
    server.closeAllConnections()
    blockNodeNetwork()
  })
  afterAll(() => void server.close())

  const get = (client: typeof http | typeof https, url: string) =>
    new Promise((done, fail) => client.get(url, done).on('error', fail))

  it('is closed for every way out', async () => {
    const url = `http://127.0.0.1:${port}`
    await expect(fetch(url)).rejects.toThrow()
    await expect(get(http, url)).rejects.toThrow('Netzwerkzugriff ist gesperrt')
    await expect(get(https, `https://127.0.0.1:${port}`)).rejects.toThrow('Netzwerkzugriff ist gesperrt')
    await expect(new Promise((done, fail) => Object.assign(new WebSocket(`ws://127.0.0.1:${port}`), { onopen: done, onerror: fail }))).rejects.toBeDefined()
    expect(() => dns.lookup('example.com', () => undefined)).toThrow('Netzwerkzugriff ist gesperrt')
    expect(() => new dns.promises.Resolver().resolve4('example.com')).toThrow('Netzwerkzugriff ist gesperrt')
    expect(() => dgram.createSocket('udp4').send('x', 53, '127.0.0.1')).toThrow('Netzwerkzugriff ist gesperrt')
    expect(requests).toBe(1)
  })

  it('still reads data URLs', async () => {
    expect(await (await fetch('data:text/plain,hallo')).text()).toBe('hallo')
  })
})
