import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { NameModel } from '../src/core/engine'
import { loadNameModel } from '../src/engine/name-model'
import { describePersons, Workspace } from './helpers'

const MODEL_DIR = resolve('resources/model')

// The weights are not part of the repository; `npm run fetch-model` loads them.
describe.skipIf(!existsSync(`${MODEL_DIR}/model.onnx`))('detection with the language model', () => {
  let model: NameModel
  let workspace: Workspace
  beforeAll(async () => {
    model = await loadNameModel(MODEL_DIR)
    workspace = await Workspace.create({ model })
  })
  afterAll(() => workspace?.remove())

  it('returns offsets into the given texts', async () => {
    const texts = ['Kein Name hier.', 'Gestern kam Thivyan Sivakumaran zur Kontrolle.', 'Mit Besa Hoxhaj telefoniert.']
    const spans = await model.find(texts, () => {}, new AbortController().signal)
    expect(spans.map((list, index) => list.map((span) => texts[index]!.slice(span.start, span.end)))).toEqual([[], ['Thivyan Sivakumaran'], ['Besa Hoxhaj']])
  })

  it('finds names that no rule announces', async () => {
    const { persons, modelUsed } = await workspace.scan({
      'a.txt': 'Gestern kam Thivyan Sivakumaran zur Kontrolle. Koch berichtet, er schlafe schlecht. Bei Lang zeigte sich eine Besserung.',
    })
    expect(modelUsed).toBe(true)
    expect(describePersons(persons).map((name) => name.slice(0, -2))).toEqual(['Koch', 'Lang', 'Thivyan Sivakumaran'])
  })

  it('does not tick drugs and places', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Medikation: Frisium 10-0-10 mg, Meronem 2x1 g/die. Geboren in Prishtina, wohnhaft in Mendrisio.' })
    expect(persons.filter((person) => person.enabled)).toEqual([])
  })

  it('does not take a time or a workload for a dose', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Agenda Montag\nThivagaran 9-10 Uhr, danach Habtemichael 10-11 Uhr\n\nArbeitspensum: Thivagaran 80 %, Habtemichael 50 %.' })
    expect(persons.filter((person) => person.enabled).map((person) => person.first || person.last).sort()).toEqual(['Habtemichael', 'Thivagaran'])
  })

  it('can be cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(model.find(['Anna Müller'], () => {}, controller.signal)).rejects.toThrow()
  })
})
