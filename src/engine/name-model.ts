/** The language model that finds person names. Runs on this computer as WebAssembly, without native code. */
import { readFile } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTick } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import type * as Ort from 'onnxruntime-web'
import type { ModelSpan, NameModel } from '../core/engine'
import { findPersons, type InferFn, labelScheme } from './model/find-persons'
import { ByteBpeTokenizer } from './model/tokenizer'

/** Blocks are read together up to this length, so that short ones do not need a run of their own. */
const BATCH_LENGTH = 12_000
const SEPARATOR = '\n\n'

export async function loadNameModel(modelDir: string): Promise<NameModel> {
  const [config, vocabulary, merges, weights] = await Promise.all([
    readFile(join(modelDir, 'config.json'), 'utf8'),
    readFile(join(modelDir, 'vocab.json'), 'utf8'),
    readFile(join(modelDir, 'merges.txt'), 'utf8'),
    readFile(join(modelDir, 'model.onnx')),
  ])
  const tokenizer = new ByteBpeTokenizer(vocabulary, merges)
  const labels = labelScheme((JSON.parse(config) as { id2label: Record<string, string> }).id2label)
  const infer = await openSession(modelDir, weights)

  /** Letterheads and headings repeat, and a second scan mostly brings the same texts. */
  const known = new Map<string, ModelSpan[]>()

  return {
    async find(allTexts, onProgress, signal) {
      if (known.size > 200_000) known.clear()
      const texts = [...new Set(allTexts)].filter((text) => !known.has(text))
      const total = texts.reduce((sum, text) => sum + text.length, 0)
      let done = 0
      onProgress(0, total)
      for (const batch of batches(texts)) {
        const joined = batch.map((index) => texts[index]!).join(SEPARATOR)
        const spans = await findPersons(joined, tokenizer, labels, async (...input) => {
          await nextTick() // Lets a request to cancel come through.
          return infer(...input)
        }, { signal, onProgress: (step, steps) => onProgress(done + Math.round((joined.length * step) / steps), total) })
        let start = 0
        for (const index of batch) {
          const { length } = texts[index]!
          const own: ModelSpan[] = []
          for (const span of spans) {
            if (span.start >= start && span.end <= start + length) {
              own.push({ start: span.start - start, end: span.end - start, score: span.score })
            }
          }
          known.set(texts[index]!, own)
          start += length + SEPARATOR.length
        }
        done += joined.length
      }
      return allTexts.map((text) => known.get(text)!)
    },
  }
}

function* batches(texts: readonly string[]): Generator<number[]> {
  let batch: number[] = []
  let length = 0
  for (const [index, text] of texts.entries()) {
    if (batch.length > 0 && length + text.length > BATCH_LENGTH) {
      yield batch
      batch = []
      length = 0
    }
    batch.push(index)
    length += text.length
  }
  if (batch.length > 0) yield batch
}

async function openSession(modelDir: string, weights: Uint8Array): Promise<InferFn> {
  // The runtime starts threads from its own files, so it has to stay outside the bundle.
  const ort = (await import(/* @vite-ignore */ pathToFileURL(join(modelDir, 'ort.mjs')).href)) as typeof Ort
  ort.env.logLevel = 'error'
  ort.env.wasm.proxy = false
  // More threads than real cores make it slower; Intel Macs have two logical ones per core.
  ort.env.wasm.numThreads = Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)))
  const session = await ort.InferenceSession.create(weights, { executionProviders: ['wasm'], enableMemPattern: false })
  return async (inputIds, attentionMask) => {
    const shape = [1, inputIds.length]
    const output = await session.run({
      input_ids: new ort.Tensor('int64', inputIds, shape),
      attention_mask: new ort.Tensor('int64', attentionMask, shape),
    })
    return output.logits!.data as Float32Array
  }
}
