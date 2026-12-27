/** Keeps the engine process alive and forwards calls to it. */
import { AbortError, UserError } from '../shared/errors'
import { RpcPeer, type CallContext, type EngineMethods, type Handlers, type MainMethods, type RpcPort } from '../shared/rpc'

export interface EngineChild {
  port: RpcPort
  onExit(listener: () => void): void
  kill(): void
}

/** A process that ends sooner than this would most likely end again at once. */
const MIN_LIFETIME_MS = 5_000
/** An engine that is stuck in a calculation cannot react to a cancellation. */
const CANCEL_TIMEOUT_MS = 10_000

export class EngineProcess {
  readonly #spawn: () => EngineChild
  readonly #handlers: Handlers<MainMethods>
  #child: EngineChild | null = null
  #peer: RpcPeer<EngineMethods, MainMethods> | null = null
  #generation = 0
  #stopped = false

  constructor(spawn: () => EngineChild, handlers: Handlers<MainMethods>) {
    this.#spawn = spawn
    this.#handlers = handlers
  }

  /** Changes when a process ends; the next one knows nothing of earlier scans. */
  get generation(): number {
    return this.#generation
  }

  start(): void {
    this.#connect()
  }

  stop(): void {
    this.#stopped = true
    this.#child?.kill()
  }

  async call<Name extends keyof EngineMethods>(
    method: Name,
    request: EngineMethods[Name]['request'],
    context: Partial<CallContext> = {},
  ): Promise<EngineMethods[Name]['result']> {
    const { signal } = context
    const peer = this.#peer ?? this.#connect()
    const child = this.#child
    let timeout: NodeJS.Timeout | undefined
    const watchCancellation = () => {
      timeout = setTimeout(() => child?.kill(), CANCEL_TIMEOUT_MS)
    }
    signal?.addEventListener('abort', watchCancellation)
    try {
      return await peer.call(method, request, context)
    } catch (error) {
      throw signal?.aborted ? new AbortError() : error
    } finally {
      signal?.removeEventListener('abort', watchCancellation)
      clearTimeout(timeout)
    }
  }

  #connect(): RpcPeer<EngineMethods, MainMethods> {
    const child = this.#spawn()
    const peer = new RpcPeer<EngineMethods, MainMethods>(child.port, this.#handlers)
    const startedAt = Date.now()
    this.#child = child
    this.#peer = peer
    child.onExit(() => {
      this.#child = null
      this.#peer = null
      this.#generation++
      peer.close(new UserError('Die Verarbeitung wurde unerwartet beendet. Bitte nochmals versuchen.'))
      if (!this.#stopped && Date.now() - startedAt >= MIN_LIFETIME_MS) this.#connect()
    })
    return peer
  }
}
