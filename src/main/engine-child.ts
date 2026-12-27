import { join } from 'node:path'
import { app, utilityProcess } from 'electron'
import type { RpcMessage } from '../shared/rpc'
import type { EngineChild } from './engine-process'

export function spawnEngine(): EngineChild {
  const resources = app.isPackaged ? process.resourcesPath : join(app.getAppPath(), 'resources')
  const child = utilityProcess.fork(
    join(import.meta.dirname, 'engine.js'),
    [join(resources, 'data'), join(resources, 'model')],
    {
      serviceName: 'Anonymisierer 2000 Engine',
      // Libraries print warnings that may quote the document.
      stdio: app.isPackaged ? 'ignore' : 'inherit',
    },
  )
  return {
    port: {
      post: (message) => child.postMessage(message),
      listen: (listener) => void child.on('message', (message: RpcMessage) => listener(message)),
    },
    onExit: (listener) => void child.once('exit', listener),
    kill: () => void child.kill(),
  }
}
