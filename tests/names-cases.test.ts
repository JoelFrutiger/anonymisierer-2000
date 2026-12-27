/** Cases from real-life notes in which a name was once missed, mixed up or replaced by mistake. */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RestorableProject } from '../src/core/engine'
import type { Person } from '../src/core/types'
import { properCase } from '../src/core/names/words'
import { describePersons, seeded, signal, Workspace } from './helpers'

let workspace: Workspace
beforeAll(async () => { workspace = await Workspace.create() })
afterAll(() => workspace.remove())

const anonymise = async (text: string, change?: (persons: Person[]) => Person[]) => (await workspace.roundTrip({ 'a.txt': text }, change)).anonymous[0]!
const restored = async (text: string) => (await workspace.roundTrip({ 'a.txt': text })).restored[0]!
const errorsOf = (issues: { level: string }[]) => issues.filter((issue) => issue.level === 'error')

describe('names that are ordinary words or places', () => {
  it('replaces a surname that is a place after a date, a time or a small word', async () => {
    const text = `Verlauf Frau Eva Roth
3.1. Roth weint viel.
08.00 Roth hat gut geschlafen. Anruf bei Roth. Mutter und Roth streiten sich. Gespräch über Roth.
Frau Roth wohnt in Basel, seit 2020 Roth genannt.`
    expect(await anonymise(text)).not.toContain('Roth')
  })

  it('does not take the end of the previous sentence for an article', async () => {
    const text = 'Frau Nora Fischer und Herr Thomas Graf. Er brauche viel. Fischer ist am Anschlag. Sie lädt ein. Graf leitet. Es war spät, als Graf anrief. Er sagt, dass ihr Fischer geholfen habe.'
    expect(await anonymise(text)).not.toMatch(/Fischer|Graf/)
  })

  it('still leaves the occupation alone', async () => {
    const text = await anonymise('Herr Urs Koch arbeitet als Koch im Bären. Ein Koch fehlt. Herr Koch ist müde.')
    expect(text).toContain('als Koch im Bären. Ein Koch fehlt.')
    expect(text.match(/Koch/g)).toHaveLength(2)
  })

  it('replaces a surname followed by a diagnosis', async () => {
    const text = 'Frau Eva Weber, Herr Urs Steiner, Frau Lea Hess.\n\nFälle: Weber (Depression), Steiner (Autismus), Hess (Epilepsie). Bei Weber Depression seit 2019. Mit Steiner Operation besprochen.'
    expect(await anonymise(text)).not.toMatch(/Weber|Steiner|Hess/)
  })

  it.each<[string, string[]]>([
    ['Frau Karin Freund ist hier. Frau Freund schläft schlecht.', ['Karin Freund f']],
    ['Herr Urs Schwager und Herr Bruno Freitag kommen am Freitag.', ['Bruno Freitag m', 'Urs Schwager m']],
    ['Name: Freund\nVorname: Karin', ['Karin Freund f']],
    ['Frau Mai Nguyen kommt im Mai.', ['Mai Nguyen f']],
    ['Frau Maria Haueter-de-la-Croix kam.', ['Maria Haueter-de-la-Croix f']],
    ['Abächerli, Jutta-Rosa', ['Jutta-Rosa Abächerli f']],
    ['Rajmond Eich kam mit Frau Eich.', ['Eich f', 'Rajmond Eich m']],
  ])('finds: %s', async (text, expected) => {
    expect(describePersons((await workspace.scan({ 'a.txt': text })).persons)).toEqual(expected)
  })
})

describe('abbreviations and everyday terms', () => {
  it('does not take abbreviations for surnames', async () => {
    const text = 'KM Sandra Brunner, KV Urs Brunner.\nKM berichtet von Trotzanfällen. KV sieht das anders.\nLG Sandra\nGruss Urs'
    const { persons } = await workspace.scan({ 'a.txt': text })
    expect(describePersons(persons, true)).toEqual(['Sandra Brunner f', 'Urs Brunner m'])
  })

  it('does not take another column for the surname', async () => {
    const { persons } = await workspace.scan({ 'patienten.csv': 'Name;Vorname;Zuweiser\nOdermatt;Priska;Dr. Nadig\nÖztürk;Mehmet;Dr. Nadig\n' })
    expect(describePersons(persons)).toEqual(['Mehmet Öztürk m', 'Nadig u', 'Priska Odermatt f'])
  })

  it('gives a man after «Mutter,» no female name', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Rosa Oberholzer ist die Mutter, Hans Oberholzer der Vater.' })
    expect(describePersons(persons)).toEqual(['Hans Oberholzer m', 'Rosa Oberholzer f'])
  })
})

describe('people with similar names', () => {
  it.each([
    'Herr Daniel Meier, geb. 1960. Herr Daniel Meyer, geb. 1991. Herr Peter Schmid und Herr Peter Schmidt.',
    'Nirushan Sivapalan ist zwölf, Kirushan Sivapalan zehn Jahre alt.',
    'Frau Melanie Tanner und Frau Mélanie Chappuis sind im gleichen Zimmer. Melanie ist laut, Mélanie leise.',
    'Herr Urs Mueller war hier. Frau Eva Müller auch.',
  ])('come back as they were: %s', async (text) => {
    expect(await restored(text)).toBe(text)
  })

  it('assigns a typing error to the closest name', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Herr Philipp Keller arbeitet. Philipp ist zufrieden. Herr Philippe Häfliger ist sein Chef. Phillippe sei nett.' })
    expect(persons.filter((person) => person.variants.length > 0).map((person) => person.last)).toEqual(['Häfliger'])
  })

  it('keeps abbreviated first names of relatives apart', async () => {
    const text = 'Familie Müller: Vater Hans Müller, Mutter Anna Müller, Tochter Lisa Müller, Sohn Tim Müller.\n\nH. Müller malt. A. Müller liest. L. Müller spielt. T. Müller schläft.'
    for (let seed = 1; seed <= 15; seed++) {
      const other = await Workspace.create({ seed: seed * 7919 })
      expect((await other.roundTrip({ 'a.txt': text })).restored[0]).toBe(text)
      await other.remove()
    }
  })

  it('looks at the first name directly beside the surname', async () => {
    const text = 'Dr. Beat Müller, Frau Anna Müller\n\nTeilnehmende:\nMüller Beat\nMüller Anna'
    const copy = await anonymise(text, (persons) => persons.map((person) => ({ ...person, enabled: person.first !== 'Beat' })))
    expect(copy).toContain('Müller Beat')
    expect(copy.match(/Müller/g)).toHaveLength(2)
  })
})

describe('addresses and joined names', () => {
  it.each([
    'Herr Peter Meier, petermeier@bluewin.ch, p.meier@hin.ch',
    'Frau Lea Ott, leaott@gmx.ch, ottlea@gmx.ch',
    'Frau Amra Hodžić, amra.hodzic@bluewin.ch',
    'Frau Sandra Keller, skeller@gmx.ch, www.praxiskeller.ch',
    'Herr Hans-Peter Müller, hanspeter.mueller@bluewin.ch',
  ])('are replaced and come back: %s', async (text) => {
    const { anonymous, restored: back } = await workspace.roundTrip({ 'a.txt': text })
    expect(anonymous[0]).not.toMatch(/meier|\bott|lea|hod[zž]i|keller|m(ü|ue)ller|hanspeter/i)
    expect(back[0]).toBe(text)
  })

  it('finds joined names in file names and paths', async () => {
    const { result } = await workspace.roundTrip({ 'annamueller_bericht.txt': 'Frau Anna Müller. Ablage: /Users/annamueller/Berichte/x.txt' })
    expect(result.files[0]!.output).not.toMatch(/annamueller/i)
    expect(await readFile(result.files[0]!.output!, 'utf8')).not.toMatch(/anna|mueller/i)
  })
})

describe('what a second look has found', () => {
  it.each([
    'Frau Rahel Gerber (rahel.gerber@kjpd.ch) und Herr Hans Müller (hans.muller@proton.me).',
    'Herr Dávid Will kam. E-Mail: david.will@bluewin.ch',
    'Gruppe: Anna Keller und Anna Frei. Anna K. spricht viel, Anna F. schweigt.',
    'KESB Stadt Zürich (kesb@stadt-zuerich.ch, www.stadt-zuerich.ch): Herr Urs Brunner und Herr Peter Keller.',
    'Herr Jan van den Berg kam. J. van den Berg ist arbeitsfähig. Gestern hat van den Berg angerufen.',
  ])('comes back: %s', async (text) => {
    const { anonymous, restored: back, persons } = await workspace.roundTrip({ 'a.txt': text })
    for (const person of persons) for (const name of [person.first, person.last.split(' ').at(-1)!]) if (name) expect(anonymous[0]).not.toContain(name)
    expect(back[0]).toBe(text)
  })

  it('replaces names that are small words in other languages', async () => {
    expect(await anonymise('Ben Staubli, geb. 3.4.2015. Ben spielt gern. In der Schule hat Ben Mühe. Herr Minh Le kam. Gestern hat Le angerufen.')).not.toMatch(/\bBen\b|\bLe\b/)
  })

  it('replaces surnames that are roles, and Bürger although it is a disease', async () => {
    const text = 'Frau Karin Mutter kam. Herr Mutter bestätigt es. Herr Eliano Bürger kam. Bürger berichtet viel.'
    expect(await anonymise(text)).not.toMatch(/Mutter|Bürger/)
  })

  it('finds a person whose name only stands in an address', async () => {
    expect(await anonymise('Von: rahel.gerber@kjpd.ch, An: info@praxis-bern.ch')).toMatch(/^Von: (?!rahel)\S+@kjpd\.ch, An: info@praxis-bern\.ch$/)
  })

  it('does not touch the end of a domain or ordinary French words', async () => {
    const text = 'M. Marchand et Mme Petit ont une petite maison avec le marchand de vin. Dr. Ch. Frei, ch.frei@hin.ch'
    const copy = await anonymise(text)
    expect(copy).toContain('une petite maison avec le marchand de vin')
    expect(copy).toMatch(/@hin\.ch$/)
  })

  it('leaves the visa of an unticked relative alone', async () => {
    const copy = await anonymise('Dr. med. Beat Müller hat Frau Anna Müller untersucht.\nVisum: B. Müller', (persons) =>
      persons.map((person) => ({ ...person, enabled: person.first !== 'Beat' })))
    expect(copy).toContain('Visum: B. Müller')
    expect(copy.match(/Müller/g)).toHaveLength(2)
  })

  it('understands replacements typed in lower case', async () => {
    const { restored: back } = await workspace.roundTrip({ 'a.txt': 'Frau Anna Müller kam.' }, (persons) => persons.map((person) => ({ ...person, fakeLast: 'hallenbarter' })))
    expect(back[0]).toBe('Frau Anna Müller kam.')
  })
})

describe('unusual forms', () => {
  it.each([
    'Frau Anna Fritsche kam. Frau Fritsches Mutter ist besorgt. Herr Dietsches Arbeit.',
    'Frau Müller-B. kommt zur Kontrolle.',
    'Frau Anna Meier-B. kommt. Meier schläft schlecht.',
    'Dr. med. Thomas R. Keller hat angerufen. Thomas Keller hat sie überwiesen.',
    'Herr Josef Z’graggen berichtet. Z’graggen ist müde.',
  ])('come back unchanged: %s', async (text) => {
    expect(await restored(text)).toBe(text)
  })

  it('joins a name that is divided between two paragraphs', async () => {
    const { anonymous } = await workspace.roundTrip({ 'a.html': '<p>Hans Oberholzer kam. Telefon mit Hans Ober-</p><p>holzer über die Noten.</p>' })
    expect(anonymous[0]).not.toMatch(/Ober-|holzer/)
    expect(anonymous[0]).toContain('<p>über die Noten.</p>')
  })
})

describe('edits in the list', () => {
  const edit = (persons: Person[], last: string, change: Partial<Person>) => persons.map((person) => (person.last === last ? { ...person, ...change } : person))

  it('refuses a single letter as a replacement', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Frau Anna Müller und Herr Urs Keller.' })
    expect(errorsOf(workspace.engine.review(edit(persons, 'Müller', { fakeLast: 'X' }), []).issues)).toHaveLength(1)
  })

  it('survives a pause while a name is being typed', async () => {
    let { persons } = await workspace.scan({ 'a.txt': 'Herr Meier und Frau Anna Müller. Anna M. kam.' })
    for (const last of ['M', 'Me', 'Meister']) {
      persons = workspace.engine.review(persons.map((person) => (person.first === '' ? { ...person, last } : person)), []).persons
    }
    const meister = persons.find((person) => person.last === 'Meister')!
    expect(meister.fakeLast.length).toBeGreaterThan(2)
    expect(() => workspace.engine.review(edit(persons, 'Müller', { fakeLast: '' }), [])).not.toThrow()
  })

  it('gives a new surname its own replacement if relatives keep the old one', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Mutter: Petra Zumstein\nVater: Urs Zumstein' })
    const changed = workspace.engine.review(persons.map((person) => (person.first === 'Urs' ? { ...person, last: 'Zumsteg' } : person)), [])
    expect(new Set(changed.persons.map((person) => person.fakeLast)).size).toBe(2)
    expect(errorsOf(changed.issues)).toEqual([])
  })

  it('does not accept a single letter as another spelling', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Frau Anna Müller kam. Frau M. berichtet, 10 m Gehstrecke.' })
    const { persons: after, issues } = workspace.engine.review(edit(persons, 'Müller', { variants: [{ text: 'M.', part: 'Müller', count: 0, enabled: true, manual: true }] }), [])
    expect(after[0]!.variants).toEqual([])
    expect(issues).toMatchObject([{ level: 'warning' }])
  })

  it('shows an error even if there is a warning for the same field', async () => {
    const { project } = await workspace.roundTrip({ 'a.txt': 'Frau Anna Müller kam.' })
    const [known] = project.persons
    const { persons } = await workspace.scan({ 'b.txt': `Frau Anna Müller kam. Frau Dr. ${known!.fakeLast} hat sie überwiesen.` }, [], project.persons)
    expect(errorsOf(workspace.engine.review(edit(persons, 'Müller', { fakeLast: 'Hallenbarter' }), []).issues).length).toBeGreaterThan(0)
  })

  it('suggests a first name for a new relative of a known family', async () => {
    const { project } = await workspace.roundTrip({ 'a.txt': 'Frau Anna Müller kam.' })
    const { persons } = await workspace.scan({ 'b.txt': 'Frau Anna Müller und Dominique Müller.' }, [], project.persons)
    const relative = persons.find((person) => person.first === 'Dominique')!
    const after = workspace.engine.suggest({ persons, personId: relative.id }, []).persons.find((person) => person.id === relative.id)!
    expect(after.fakeFirst).not.toBe(relative.fakeFirst)
    expect(after.fakeLast).toBe(relative.fakeLast)
  })
})

describe('safeguards', () => {
  it('does not write a document that changed after the scan', async () => {
    const { files, persons } = await workspace.scan({ 'a.txt': 'Frau Anna Müller kam.' })
    await writeFile(files[0]!.path, 'Frau Anna Müller kam. Herr Thivyan Sivakumaran auch.')
    const { files: outcome } = await workspace.engine.anonymize({ files, persons, never: [], outputDir: join(workspace.directory, 'changed') }, () => {}, signal)
    expect(outcome[0]).toMatchObject({ output: null, error: expect.stringContaining('seit dem Scan geändert') })
  })

  it('has enough names for a list of 900 patients', async () => {
    const random = seeded(3)
    const lines = (await readFile('resources/data/surnames.tsv', 'utf8')).split('\n').map((line) => line.split('\t')).filter(([name, count]) => Number(count) > 200 && /^\p{Lu}\p{Ll}+$/u.test(name!))
    const rows = Array.from({ length: 900 }, () => `${lines[Math.floor(random() * lines.length)]![0]};Peter`)
    const { persons } = await workspace.scan({ 'liste.csv': `Name;Vorname\n${rows.join('\n')}\n` })
    expect(persons.length).toBeGreaterThan(600)
    expect(new Set(persons.map((person) => person.fakeLast)).size).toBe(new Set(persons.map((person) => person.last.toLowerCase())).size)
  })
})

describe('choosing the project', () => {
  const person = (id: string, first: string, last: string, fakeFirst: string, fakeLast: string): Person => ({
    id, first, last, gender: 'f', fakeFirst, fakeLast, enabled: true, confidence: 'high', reasons: [], count: 1, variants: [], occurrences: [],
  })
  const project = (id: string, persons: Person[]): RestorableProject => ({
    version: 1, id, title: `Bericht ${id}`, createdAt: '', updatedAt: '', persons, files: [],
    folders: { anonymized: join(workspace.directory, 'in', `Fall ${id}`), restored: join(workspace.directory, 'back', `Fall ${id}`) },
  })
  const restore = async (texts: Record<string, string>) => {
    const files = await workspace.files(texts)
    const projects = [
      project('1', [person('a', 'Anna', 'Müller', 'Lydia', 'Gschwind')]),
      project('2', [person('b', 'Sonja', 'Keller', 'Lydia', 'Riedweg')]),
    ]
    return workspace.engine.restore(files.map((file) => file.path), projects, () => {}, signal)
  }

  it('asks if two projects fit equally well', async () => {
    const { files } = await restore({ 'zwei.txt': 'Lydia schläft schlecht.' })
    expect(files[0]).toMatchObject({ output: null, projectId: null, error: expect.stringContaining('«Bericht 1», «Bericht 2»') })
  })

  it('chooses for each document on its own', async () => {
    const { files, restored: names } = await restore({ 'eins.txt': 'Frau Lydia Gschwind kam.', 'andere.txt': 'Frau Lydia Riedweg kam.' })
    expect(files.map((file) => file.projectId)).toEqual(['1', '2'])
    expect(await readFile(files[1]!.output!, 'utf8')).toBe('Frau Sonja Keller kam.')
    expect(names).toEqual([{ fake: 'Lydia Gschwind', real: 'Anna Müller', count: 1 }, { fake: 'Lydia Riedweg', real: 'Sonja Keller', count: 1 }])
  })

  it('writes into the folder of the project and keeps sub-folders of its copies', async () => {
    const { files } = await restore({
      'Fall 1/Gschwind/Bericht.txt': 'Frau Lydia Gschwind kam.', 'anderswo/Neu.txt': 'Frau Lydia Riedweg kam.',
    })
    expect(files.map((file) => file.output)).toEqual([
      join(workspace.directory, 'back', 'Fall 1', 'Müller', 'Bericht (zurückgeführt).txt'),
      join(workspace.directory, 'back', 'Fall 2', 'Neu (zurückgeführt).txt'),
    ])
  })

  it('asks if each of two projects knows another name, however often it occurs', async () => {
    const { files } = await restore({ 'gemischt.txt': 'Gschwind und Riedweg. Frau Riedweg kommt, Riedweg geht.' })
    expect(files[0]).toMatchObject({ output: null, error: expect.stringContaining('passen zu mehreren Projekten') })
  })

  it('says which name of another project is still there', async () => {
    const files = await workspace.files({ 'gast.txt': 'Frau Lydia Gschwind kam mit Herrn Riedweg.' })
    const projects = [project('1', [person('a', 'Anna', 'Müller', 'Lydia', 'Gschwind')]), project('3', [person('b', 'Urs', 'Keller', 'Livio', 'Riedweg')])]
    const { files: [outcome] } = await workspace.engine.restore([files[0]!.path], projects, () => {}, signal)
    expect(outcome).toMatchObject({
      projectId: '1', warnings: ['«Riedweg» ist auch im Projekt «Bericht 3» als Ersatzname gespeichert und wurde hier nicht verändert.'],
    })
  })

  it('leaves nothing behind after a cancellation', async () => {
    const files = await workspace.files({ 'x/eins.txt': 'Frau Lydia Gschwind kam.', 'x/zwei.txt': 'Frau Lydia Gschwind ging.' })
    const target = project('9', [person('a', 'Anna', 'Müller', 'Lydia', 'Gschwind')])
    const controller = new AbortController()
    const cancelSecond = ({ done }: { done: number }) => { if (done === 1) controller.abort() }
    await expect(workspace.engine.restore(files.map((file) => file.path), [target], cancelSecond, controller.signal)).rejects.toThrow('Abgebrochen')
    expect(await readdir(target.folders.restored)).toEqual([])
  })

  it('warns if a replacement of version 1.0 has two meanings', async () => {
    const files = await workspace.files({ 'y/a.txt': 'Andreas Mutter besucht Andreas.' })
    const target = project('8', [person('a', 'Julia', '', 'Andrea', ''), person('b', 'Peter', '', 'Andreas', '')])
    const { files: [outcome] } = await workspace.engine.restore([files[0]!.path], [target], () => {}, signal)
    expect(outcome!.warnings).toEqual(['«Andreas» kann in diesem Projekt für mehrere Namen stehen: Julia, Peter. Bitte prüfen.'])
  })
})

describe('replacements that could not be undone', () => {
  const known: Person = {
    id: 'k', first: 'Anna', last: '', gender: 'f', fakeFirst: 'Marina', fakeLast: '', enabled: true, confidence: 'high', reasons: [], count: 1, variants: [], occurrences: [],
  }
  const withFake = (persons: Person[], first: string, fakeFirst: string) => persons.map((one) => (one.first === first ? { ...one, fakeFirst } : one))

  it('refuses one that earlier copies of the project contain, also if its person is not in the list any more', async () => {
    const { persons } = await workspace.scan({ 'k1/a.txt': 'Frau Julia Zgraggen kommt.' }, [], [known])
    const review = (list: Person[]) => errorsOf(workspace.engine.review(withFake(list, 'Julia', 'Marina'), []).issues)
    const error = expect.objectContaining({ field: 'fakeFirst', message: '«Marina» wird schon für einen anderen Namen verwendet.' })
    expect(review(persons.filter(({ id }) => id !== 'k'))).toEqual([error])
    expect(review(persons.map((one) => (one.id === 'k' ? { ...one, enabled: false } : one)))).toEqual([error])
  })

  it('remembers the replacements of a run when the user goes back to the list', async () => {
    const { persons, files } = await workspace.scan({ 'k6/a.txt': 'Frau Julia Zgraggen und Frau Eva Hoxhaj kommen.' })
    const { persons: [julia] } = { persons: persons.filter(({ first }) => first === 'Julia') }
    await workspace.engine.anonymize({ files, persons, never: [], outputDir: join(workspace.directory, 'k6') }, () => {}, signal)
    const others = persons.filter((one) => one !== julia)
    expect(errorsOf(workspace.engine.review(withFake(others, 'Eva', julia!.fakeFirst), []).issues)).toHaveLength(1)
    // Another replacement for herself is fine: the new copy takes the place of the old one.
    expect(errorsOf(workspace.engine.review(withFake(persons, 'Julia', 'Nora'), []).issues)).toEqual([])
  })

  it('lets the user correct a name that keeps its replacement', async () => {
    const { persons } = await workspace.scan({ 'k2/a.txt': 'Anja kommt.' }, [], [known])
    const corrected = persons.map((one) => (one.id === 'k' ? { ...one, first: 'Anja' } : one)).filter(({ id, first }) => id === 'k' || first !== 'Anja')
    expect(errorsOf(workspace.engine.review(corrected, []).issues)).toEqual([])
  })

  it('refuses one that is the genitive of another', async () => {
    const { persons } = await workspace.scan({ 'k3/a.txt': 'Frau Julia Zgraggen und Herr Peter Hoxhaj kommen.' })
    const { issues } = workspace.engine.review(withFake(withFake(persons, 'Julia', 'Andrea'), 'Peter', 'Andreas'), [])
    expect(errorsOf(issues)).toEqual([expect.objectContaining({ message: expect.stringMatching(/^«Andreas?» und «Andreas?» lassen sich im Genitiv nicht unterscheiden/) })])
  })

  it('warns if a first name does not fit the gender', async () => {
    const { persons } = await workspace.scan({ 'k4/a.txt': 'Frau Julia Zgraggen kommt.' })
    expect(workspace.engine.review(withFake(persons, 'Julia', 'Thomas'), []).issues)
      .toEqual([expect.objectContaining({ level: 'warning', message: '«Thomas» ist ein männlicher Vorname.' })])
  })

  it('brings back a genitive at the end of a sentence', async () => {
    const text = 'Frau Julia Zgraggen kommt. Das Auto ist Julias. ‹Ja›, sagt sie, es sei ‚das Auto Julias‘ und Julias\n'
    const { anonymous, restored: back } = await workspace.roundTrip({ 'k5/a.txt': text }, (persons) => withFake(persons, 'Julia', 'Ines'))
    expect(anonymous[0]).toContain('Das Auto ist Ines’.')
    expect(back[0]).toBe(text)
  })
})

describe('what stays and what is only noticed', () => {
  it('joins a divided name with everything that comes before it', async () => {
    const { anonymous } = await workspace.roundTrip({ 'd1/a.txt': 'Patient Ober-\n\nKontakt Ober-\n\nholzer kam gestern. Herr Hans Oberholzer.' })
    expect(anonymous[0]).not.toMatch(/Ober|holzer/)
    expect(anonymous[0]).toMatch(/^Patient (\p{L}+)\n\nKontakt \1\n\nkam gestern/u)
  })

  it('reads names with decomposed umlauts', () => {
    expect(properCase('mu\u0308ller meier')).toBe('M\u00fcller Meier')
    expect(properCase('MU\u0308LLER-MEIER')).toBe('M\u00fcller-Meier')
  })

  it('leaves a full name on the never list alone, even if it is added by hand', async () => {
    const never = ['Julia Oberholzer']
    const { persons, files } = await workspace.scan({ 'n1/a.txt': 'Frau Julia Oberholzer kam mit Peter Hoxhaj.' }, never)
    const added = workspace.engine.addPerson({ persons, first: 'Julia', last: 'Oberholzer', gender: 'f' }, never)
    const { files: [outcome] } = await workspace.engine.anonymize({ files, persons: added.persons, never, outputDir: join(workspace.directory, 'n1') }, () => {}, signal)
    expect(await readFile(outcome!.output!, 'utf8')).toMatch(/^Frau Julia Oberholzer kam mit (?!Peter)/)
  })

  it('points out a name inside a word of the file name', async () => {
    const { result } = await workspace.roundTrip({ 'berichtjulia.txt': 'Frau Julia Zgraggen kommt.', 'bericht.txt': 'Julia geht.' })
    expect(result.files.map((file) => file.warnings)).toEqual([[expect.stringContaining('«berichtjulia»')], []])
  })

  it('points out a name in the style sheet of a web page', async () => {
    const { result } = await workspace.roundTrip({ 'a.html': '<style>p:before{content:"Julia"}</style><p>Frau Julia Zgraggen<input name="Julia">' })
    expect(result.files[0]!.warnings).toEqual([expect.stringContaining('In den technischen Angaben der Datei steht noch: «Julia»')])
    expect(await readFile(result.files[0]!.output!, 'utf8')).not.toContain('name="Julia"')
  })
})
