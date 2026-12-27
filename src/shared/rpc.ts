/**
 * Typed calls between the main process and the engine process. Both sides are
 * equal peers: main calls `EngineMethods`, the engine calls `MainMethods`.
 */
import type { OnProgress, RestorableProject, ScanRequest, WriteRequest } from '../core/engine'
import type { FileOutcome, Person, Progress, RestoreResult, ScanResult } from '../core/types'
import type { NameSuggestionRequest, NewPersonRequest, ReviewResult } from './api'
import { AbortError, deserializeError, serializeError, type SerializedError } from './errors'

export interface EngineMethods {
  scan: { request: ScanRequest; result: ScanResult }
  review: { request: { persons: Person[]; never: string[] }; result: ReviewResult }
  suggest: { request: { suggestion: NameSuggestionRequest; never: string[] }; result: ReviewResult }
  addPerson: { request: { person: NewPersonRequest; never: string[] }; result: ReviewResult }
  anonymize: { request: WriteRequest; result: { persons: Person[]; files: FileOutcome[] } }
  restore: { request: { paths: string[]; projects: RestorableProject[] }; result: RestoreResult }
}

export interface MainMethods {
  htmlToPdf: { request: { html: string; page: { widthPt: number; heightPt: number } }; result: Uint8Array }
}

type MethodMap<Methods> = { [Name in keyof Methods]: { request: unknown; result: unknown } }

export interface CallContext {
  signal: AbortSignal
  onProgress: OnProgress
}

export type Handlers<Methods extends MethodMap<Methods>> = {
  [Name in keyof Methods]: (
    request: Methods[Name]['request'],
    context: CallContext,
  ) => Methods[Name]['result'] | Promise<Methods[Name]['result']>
}

export type RpcMessage =
  | { type: 'call'; id: number; method: string; request: unknown }
  | { type: 'cancel'; id: number }
  | { type: 'progress'; id: number; progress: Progress }
  | { type: 'result'; id: number; result: unknown }
  | { type: 'error'; id: number; error: SerializedError }

export interface RpcPort {
  post(message: RpcMessage): void
  listen(listener: (message: RpcMessage) => void): void
}

interface PendingCall {
  resolve(result: unknown): void
  reject(error: Error): void
  onProgress: OnProgress | undefined
}

export class RpcPeer<Remote extends MethodMap<Remote>, Local extends MethodMap<Local>> {
  readonly #port: RpcPort
  readonly #handlers: Handlers<Local>
  readonly #pending = new Map<number, PendingCall>()
  readonly #running = new Map<number, AbortController>()
  #lastId = 0

  constructor(port: RpcPort, handlers: Handlers<Local>) {
    this.#port = port
    this.#handlers = handlers
    port.listen((message) => this.#receive(message))
  }

  async call<Name extends keyof Remote & string>(
    method: Name,
    request: Remote[Name]['request'],
    { signal, onProgress }: Partial<CallContext> = {},
  ): Promise<Remote[Name]['result']> {
    if (signal?.aborted) throw new AbortError()
    const id = ++this.#lastId
    const cancel = () => this.#port.post({ type: 'cancel', id })
    try {
      const result = new Promise<unknown>((resolve, reject) => this.#pending.set(id, { resolve, reject, onProgress }))
      this.#port.post({ type: 'call', id, method, request })
      signal?.addEventListener('abort', cancel)
      return await result
    } finally {
      signal?.removeEventListener('abort', cancel)
      this.#pending.delete(id)
    }
  }

  /** The other side is gone: its answers will never come and nobody waits for ours. */
  close(reason: Error): void {
    for (const { reject } of this.#pending.values()) reject(reason)
    for (const controller of this.#running.values()) controller.abort(new AbortError())
  }

  #receive(message: RpcMessage): void {
    switch (message.type) {
      case 'call':
        void this.#answer(message.id, message.method, message.request)
        break
      case 'cancel':
        this.#running.get(message.id)?.abort(new AbortError())
        break
      case 'progress':
        this.#pending.get(message.id)?.onProgress?.(message.progress)
        break
      case 'result':
        this.#pending.get(message.id)?.resolve(message.result)
        break
      case 'error':
        this.#pending.get(message.id)?.reject(deserializeError(message.error))
        break
    }
  }

  async #answer(id: number, method: string, request: unknown): Promise<void> {
    const controller = new AbortController()
    const { signal } = controller
    this.#running.set(id, controller)
    const onProgress: OnProgress = (progress) => {
      if (!signal.aborted) this.#port.post({ type: 'progress', id, progress })
    }
    try {
      if (!Object.hasOwn(this.#handlers, method)) throw new Error(`Unbekannte Methode ${method}`)
      const handler = this.#handlers[method as keyof Local] as (request: unknown, context: CallContext) => unknown
      this.#port.post({ type: 'result', id, result: await handler(request, { signal, onProgress }) })
    } catch (error) {
      this.#port.post({ type: 'error', id, error: serializeError(signal.aborted ? new AbortError() : error) })
    } finally {
      this.#running.delete(id)
    }
  }
}
