/** Entry of the engine process (Electron utilityProcess, arguments: data folder, model folder). */
import { Engine, type NameModel } from '../core/engine'
import { blockNodeNetwork } from '../shared/no-network'
import { type EngineMethods, type MainMethods, type RpcMessage, RpcPeer } from '../shared/rpc'
import { createHandlers } from './handlers'

const [dataDir, modelDir] = process.argv.slice(2) as [string, string]
const { parentPort } = process

blockNodeNetwork()

const main = new RpcPeer<MainMethods, EngineMethods>(
  {
    post: (message) => parentPort.postMessage(message),
    listen: (listener) => void parentPort.on('message', ({ data }) => listener(data as RpcMessage)),
  },
  createHandlers(() => engine),
)

const engine = startEngine()
// Reported by the calls that need the engine.
engine.catch(() => undefined)

async function startEngine(): Promise<Engine> {
  return Engine.create({
    dataDir,
    model: await loadModel(),
    host: { htmlToPdf: (html, page) => main.call('htmlToPdf', { html, page }) },
  })
}

/** The app also works without the model, only less thoroughly; the scan result says so. */
async function loadModel(): Promise<NameModel | null> {
  try {
    const { loadNameModel } = await import('./name-model')
    return await loadNameModel(modelDir)
  } catch {
    return null
  }
}
