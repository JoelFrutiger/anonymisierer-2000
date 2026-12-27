// Fills resources/model: the language model (pinned revision, checked) and the WebAssembly runtime from node_modules.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const REVISION = 'c97b64d2b3d189c25e13de2c2437e08150cc26ea'
const BASE_URL = `https://huggingface.co/syntriq/tarn-german-pii-base/resolve/${REVISION}`
const FILES = [
  ['config.json', 'config.json', 'c3d5f5888d9f4bca3301f854b0434e1f39a49a553194b300597ce2ac3fede524'],
  ['vocab.json', 'vocab.json', '5d1e2ec0a14d4d271510ecee4f1fe9656fc5c4511a30123933ac80955daa0a94'],
  ['merges.txt', 'merges.txt', '7b6f87b24c75de84dbff24a2499a1648b12760f30410776f8c556144bade7ba6'],
  ['onnx/model_quantized.onnx', 'model.onnx', '71941f887865abc799f671d0a8e672294cc82f28e35f6d2586c80ec825da8715'],
]
const WASM = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']

const root = resolve(import.meta.dirname, '..')
const target = join(root, 'resources/model')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

await mkdir(target, { recursive: true })
for (const [source, name, expected] of FILES) {
  const path = join(target, name)
  const existing = await readFile(path).catch(() => null)
  if (existing && sha256(existing) === expected) continue
  console.log(`Loading ${name} ...`)
  const response = await fetch(`${BASE_URL}/${source}`)
  if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (sha256(bytes) !== expected) throw new Error(`${source}: unexpected checksum`)
  await writeFile(path, bytes)
}

// The runtime looks for the WebAssembly files next to itself and has to work without node_modules, so it becomes one file.
const runtime = join(root, 'node_modules/onnxruntime-web/dist')
for (const name of WASM) await copyFile(join(runtime, name), join(target, name))
await build({
  configFile: false,
  logLevel: 'error',
  ssr: { noExternal: true },
  build: {
    ssr: join(runtime, 'ort.node.min.mjs'),
    outDir: target,
    emptyOutDir: false,
    rollupOptions: { external: [/ort-wasm-simd-threaded/], output: { format: 'es', entryFileNames: 'ort.mjs' } },
  },
})
if (/(?:from|import)\s*["']onnxruntime/.test(await readFile(join(target, 'ort.mjs'), 'utf8'))) throw new Error('ort.mjs still imports a package')
console.log('resources/model is complete.')
