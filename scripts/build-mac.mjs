// Builds release/Anonymisierer-2000-<version>-mac-intel.zip. Works on Windows (needs WSL) and Linux, see scripts/mac/package-mac.mjs.
import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const stage = join(root, 'dist/app')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

function run(script, ...args) {
  const { status } = spawnSync(process.execPath, [join(root, script), ...args], { cwd: root, stdio: 'inherit' })
  if (status !== 0) process.exit(status ?? 1)
}

/** Notices of everything that is bundled into the app, in one file. */
async function writeLicenses(directory) {
  const packages = ['react', 'react-dom', 'fflate', 'iconv-lite', 'word-extractor', 'pdfjs-dist']
  const sections = await Promise.all(packages.map(async (name) => {
    const { version, license } = JSON.parse(await readFile(join(root, 'node_modules', name, 'package.json'), 'utf8'))
    return `${name} ${version} (${license})\n\n${(await readFile(join(root, 'node_modules', name, 'LICENSE'), 'utf8')).trim()}`
  }))
  const mit = (await readFile(join(root, 'node_modules/react/LICENSE'), 'utf8')).replace(/Copyright .*/, 'Copyright (c) Microsoft Corporation').trim()
  sections.push(`onnxruntime-web (MIT)\n\n${mit}`)
  sections.push('syntriq/tarn-german-pii-base (Apache-2.0)\nhttps://huggingface.co/syntriq/tarn-german-pii-base\nBased on GeistBERT/GeistBERT_base. Quantised weights, unchanged.\nLicence text: see pdfjs-dist above.')
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'THIRD-PARTY.txt'), sections.join(`\n\n${'='.repeat(80)}\n\n`) + '\n')
  await cp(join(root, 'resources/data/LICENSES.md'), join(directory, 'NAME-DATA.md'))
}

run('scripts/fetch-model.mjs')
run('node_modules/electron-vite/bin/electron-vite.js', 'build')
await rm(join(root, 'dist'), { recursive: true, force: true })
await cp(join(root, 'out'), join(stage, 'out'), { recursive: true })
const { name, productName, version, description, type, main } = manifest
await writeFile(join(stage, 'package.json'), JSON.stringify({ name, productName, version, description, type, main }, null, 2))
await writeLicenses(join(root, 'dist/licenses'))
run(
  'scripts/mac/package-mac.mjs',
  '--app', stage, '--name', productName, '--bundle-id', 'ch.anonymisierer2000.app', '--version', version,
  '--icon', join(root, 'build/icon.icns'), '--out', join(root, 'release'), '--cache', join(root, '.cache/mac'),
  '--extra', join(root, 'resources/data'), '--extra', join(root, 'resources/model'), '--extra', join(root, 'dist/licenses'),
)
