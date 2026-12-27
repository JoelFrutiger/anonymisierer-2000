import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { fold, mapNameParts, nameParts, properCase, soundCode, splitWords } from '../src/core/names/words'
import { describePersons, Workspace } from './helpers'

let workspace: Workspace
beforeAll(async () => { workspace = await Workspace.create() })
afterAll(() => workspace.remove())

const personsIn = async (text: string, includeUncertain = false) =>
  describePersons((await workspace.scan({ 'text.txt': text })).persons, includeUncertain)

describe('words', () => {
  it('finds words across soft hyphens and line breaks', () => {
    expect(splitWords('Frau Mül\u00ADler und Schnei-\nder, Müller-\nund Meier-Kinder').map((word) => word.text))
      .toEqual(['Frau', 'Müller', 'und', 'Schneider', 'Müller', 'und', 'Meier', 'Kinder'])
  })

  it('treats spellings with and without umlaut alike', () => {
    expect(fold('MÜLLER')).toBe(fold('Mueller'))
    expect(fold('Müller')).toBe('mueller')
    expect(fold('Đorđević')).toBe('dordevic')
  })

  it('separates small words from the significant parts of a surname', () => {
    expect(nameParts('von Allmen-Müller', 'last')).toEqual(['Allmen', 'Müller'])
    expect(nameParts('de la Cruz', 'last')).toEqual(['Cruz'])
    expect(nameParts('Ben', 'first')).toEqual(['Ben'])
    expect(mapNameParts('von Allmen-Müller', 'last', (_, index) => ['A', 'B'][index]!)).toBe('von A-B')
  })

  it('normalises capitals', () => {
    expect(properCase('MÜLLER-MEIER')).toBe('Müller-Meier')
    expect(properCase('VON ALLMEN')).toBe('von Allmen')
  })

  it('gives names that sound alike the same code', () => {
    expect(new Set(['meier', 'meyer', 'maier', 'mayr'].map(soundCode)).size).toBe(1)
    expect(soundCode('mueller')).not.toBe(soundCode('keller'))
  })
})

describe('detection by rules', () => {
  it.each<[string, string[]]>([
    ['Frau Müller berichtet über Schlafstörungen.', ['Müller f']],
    ['Zuweisung durch Herrn Dr. med. Beat Zgraggen vom 3. Mai.', ['Beat Zgraggen m']],
    ['Die Patientin Anna Keller lebt mit ihrem Sohn Leon in Bern.', ['Anna Keller f', 'Leon m']],
    ['Herr Koch arbeitet als Koch im Restaurant.', ['Koch m']],
    ['Name: Brunner\nVorname: Sandra\nGeburtsdatum: 12.03.1985', ['Sandra Brunner f']],
    ['Brunner, Sandra, geb. 12.03.1985', ['Sandra Brunner f']],
    ['BRUNNER Sandra, geb. 12.03.1985', ['Sandra Brunner f']],
    ['Mutter: Ursula von Allmen, Vater: Hans-Peter von Allmen', ['Hans-Peter von Allmen m', 'Ursula von Allmen f']],
    ['Herr Besnik Krasniqi und seine Frau Arjeta Krasniqi', ['Arjeta Krasniqi f', 'Besnik Krasniqi m']],
    ['Frau Müllers Tochter besucht den Kindergarten.', ['Müller f']],
    ['H. Meier hat angerufen.', ['H. Meier u']],
    ['Prof. Dr. Peter Schmid-Keller, Chefarzt', ['Peter Schmid-Keller m']],
    ['Kontaktperson: Maria da Silva (Schwester)', ['Maria da Silva f']],
    ['herr bachmann meldet sich, gespräch mit markus wenger', ['Bachmann m', 'Markus Wenger m']],
    ['herr kurz hat heute abgesagt', ['Kurz m']],
    ['Müllers Ehefrau war beim Gespräch dabei.', ['Müller u']],
    ['Als Beat fünf Jahre alt war, trennten sich die Eltern.', ['Beat m']],
    ['Dr. med. Inge Crohn behandelt den Morbus Crohn.', ['Inge Crohn f']],
    ['Patient: Holger M. Recklinghausen, geb. 1.2.1970', ['Holger M. Recklinghausen m']],
    ['Dres. med. Hug und Pfister, Gemeinschaftspraxis', ['Hug u', 'Pfister u']],
    ['Der Sohn Emre besucht die 5. Klasse.', ['Emre m']],
  ])('%s', async (text, expected) => {
    expect(await personsIn(text)).toEqual(expected)
  })

  it.each([
    'Diagnose: Morbus Parkinson, Verdacht auf Alzheimer-Demenz.',
    'Im Beck-Depressions-Inventar (BDI-II) erreichte die Patientin 24 Punkte.',
    'Die Mutter leidet an Depressionen, der Vater an einer Hypertonie.',
    'Im Winter und im August geht es ihr besser. Der Bauer und der Koch wohnen in Basel.',
    'Medikation: Sertralin 50 mg, Quetiapin 25 mg. Verlauf: stabil.',
    'Sehr geehrte Damen und Herren, freundliche Grüsse aus Zürich',
    'Er wohnt an der Robert-Koch-Strasse 17 und war im Klara-Spital, danach in St. Anna.',
    'Mitralvitium (MI II, MS II), Metamizol-Na, GOT 17 Uli, MR Schädel unauffällig.',
    'Frau Doktor, die Schmerzen sind stark. Herr Kollege, besten Dank.',
  ])('finds nobody in: %s', async (text) => {
    expect(await personsIn(text)).toEqual([])
  })

  it('does not take the noun after a surname for a part of the name', async () => {
    expect(await personsIn('Bei Frau Müller Depressionen und bei Herrn Weber Angstzustände festgestellt.')).toEqual(['Müller f', 'Weber m'])
  })

  it('keeps members of a family apart by their salutation', async () => {
    const persons = await personsIn('Hans Müller kam zum Gespräch. Herr Müller war pünktlich. Frau Müller blieb zu Hause.')
    expect(persons).toEqual(['Hans Müller m', 'Müller f'])
  })

  it('joins full name, surname and first name into one person', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Anna Keller ist 34. Frau Keller arbeitet. Anna schläft schlecht.' })
    expect(describePersons(persons)).toEqual(['Anna Keller f'])
    expect(persons[0]!.count).toBe(3)
  })

  it('reads names from tables with separate columns', async () => {
    const { persons } = await workspace.scan({ 'liste.csv': 'Nr;Name;Vorname;Ort\n1;Meier;Lukas;Bern\n2;Sivakumaran;Thivya;Basel\n' })
    expect(describePersons(persons).map((name) => name.slice(0, -2))).toEqual(['Lukas Meier', 'Thivya Sivakumaran'])
  })

  it('does not take a header row for a form', async () => {
    const { persons } = await workspace.scan({ 'kontakte.csv': 'Name;Vorname;Beziehung\nMeier;Lukas;Bruder\n' })
    expect(describePersons(persons, true)).toEqual(['Lukas Meier m'])
  })

  it('reads names from file and folder names', async () => {
    const { persons } = await workspace.scan({ 'Berichte/Zgraggen_Martina_2024.txt': 'Kein Name im Text.' })
    expect(describePersons(persons)).toEqual(['Martina Zgraggen f'])
  })

  it('recognises misspelt names as the same person', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Frau Sandra Zimmermann kam. Frau Zimmermann ging. Zimmremann kam wieder. Frau Zimermann rief an. Sandar war müde.' })
    expect(describePersons(persons)).toEqual(['Sandra Zimmermann f'])
    expect(persons[0]!.variants.map((variant) => variant.text).sort()).toEqual(['Sandar', 'Zimermann', 'Zimmremann'])
  })

  it('leaves out names on the never list', async () => {
    const text = 'Frau Dr. Eva Steiner behandelt Hans Müller. Eva Steiner und Hans Müller sprechen.'
    const { persons } = await workspace.scan({ 'a.txt': text }, ['Dr. Eva Steiner'])
    expect(describePersons(persons)).toEqual(['Hans Müller m'])
  })

  it('lists a namesake of somebody on the never list and says so', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Hans Oberholzer kam mit Frau Oberholzer.' }, ['Hans Oberholzer'])
    expect(describePersons(persons)).toEqual(['Oberholzer f'])
    expect(persons[0]!.reasons.join()).toContain('«Hans Oberholzer» in «Nie anonymisieren»')
  })
})

describe('anonymise and restore', () => {
  const report = `Bericht über Frau Anna Müller-Weber, geb. 1.2.1980

Frau Müller-Weber (Anna) lebt mit ihrem Mann Hans Müller in Thun. Hans’ Mutter, H. Müllers Schwester
und Müllers Hund kamen mit. MÜLLER HANS ist Koch, der Koch heisst Herr Koch. Anna.mueller@bluewin.ch
Ein Gespräch mit Frau Müller-\nWeber und Mülller Hans.`

  it('leaves no name behind and brings every name back', async () => {
    const { anonymous, restored, persons, issues } = await workspace.roundTrip({ 'Bericht Müller Anna.txt': report })
    expect(issues.filter((issue) => issue.level === 'error')).toEqual([])
    expect(anonymous[0]).not.toMatch(/m(ü|ue)l+er|weber|anna|hans/i)
    expect(anonymous[0]).toContain('der Koch heisst')
    expect(anonymous[0]).toContain('geb. 1.2.1980')
    expect(persons.find((person) => person.first === 'Hans')!.gender).toBe('m')
    expect(restored[0]).toBe(report.replace('Mülller', 'Müller').replace('Anna.mueller', 'Anna.mueller'))
  })

  it('keeps the genitive of a name that is in no list', async () => {
    const text = 'Herr Thivyan Sivakumaran kam. Herr Sivakumarans Mutter auch. Thivyans Arzt nicht.'
    expect((await workspace.roundTrip({ 'a.txt': text })).restored[0]).toBe(text)
  })

  it('protects a disease in spite of a patient with that name', async () => {
    const { anonymous } = await workspace.roundTrip({ 'a.txt': 'Frau Eva Beck. Im Beck-Depressions-Inventar erreichte Frau Beck 24 Punkte.' })
    expect(anonymous[0]).toContain('Im Beck-Depressions-Inventar')
    expect(anonymous[0]!.match(/Beck/g)).toHaveLength(1)
  })

  it('keeps replacements of a saved project when documents are added', async () => {
    const { project } = await workspace.roundTrip({ 'a.txt': 'Frau Sandra Brunner und Herr Urs Brunner.' })
    const { persons } = await workspace.scan({ 'b.txt': 'Frau Sandra Brunner, Herr Beat Zgraggen und Lea Brunner.' }, [], project.persons)
    const sandra = persons.find((person) => person.first === 'Sandra')!
    expect(sandra.fakeLast).toBe(project.persons.find((person) => person.first === 'Sandra')!.fakeLast)
    expect(persons.find((person) => person.first === 'Lea')!.fakeLast).toBe(sandra.fakeLast)
    const { persons: edited, issues } = workspace.engine.review(persons.map((person) => (person === sandra ? { ...person, fakeLast: 'Hallenbarter' } : person)), [])
    expect(edited.find((person) => person.first === 'Sandra')!.fakeLast).toBe(sandra.fakeLast)
    expect(issues).toMatchObject([{ field: 'fakeLast', level: 'warning' }])
  })

  it('renames the files as well', async () => {
    const { result, restoreResult } = await workspace.roundTrip({ 'Zimmermann_Sandra.txt': 'Frau Sandra Zimmermann' })
    expect(result.files[0]!.output).not.toMatch(/zimmermann|sandra/i)
    expect(restoreResult.files[0]!.output).toMatch(/Zimmermann_Sandra \(zurückgeführt\)\.txt$/)
  })

  it('gives relatives the same new surname and everybody a name of the same gender', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Mutter: Petra Zumstein\nVater: Urs Zumstein\nSohn: Tim Zumstein' })
    expect(new Set(persons.map((person) => person.fakeLast)).size).toBe(1)
    expect(new Set(persons.map((person) => person.fakeFirst)).size).toBe(3)
    expect(persons.map((person) => person.gender).sort()).toEqual(['f', 'm', 'm'])
  })

  it('keeps persons who were unticked', async () => {
    const text = 'Frau Sandra Brunner und Herr Martin Zgraggen. Frau Brunner kam, Herr Zgraggen ging.'
    const { anonymous } = await workspace.roundTrip({ 'a.txt': text }, (persons) =>
      persons.map((person) => ({ ...person, enabled: person.last !== 'Zgraggen' })))
    expect(anonymous[0]).toContain('Herr Martin Zgraggen')
    expect(anonymous[0]).toContain('Herr Zgraggen ging')
    expect(anonymous[0]).not.toContain('Brunner')
  })

  it('anonymises names in sloppy lower case notes', async () => {
    const { anonymous } = await workspace.roundTrip({ 'a.txt': 'Frau Sandra Zgraggen. tel mit zgraggen, sandra sagt ab' })
    expect(anonymous[0]).not.toMatch(/zgraggen|sandra/i)
  })

  it('puts names back into a new text written with the replacements', async () => {
    const { project, persons } = await workspace.roundTrip({ 'a.txt': 'Frau Sandra Brunner und ihr Sohn Tim Brunner.' })
    const sandra = persons.find((person) => person.first === 'Sandra')!
    const tim = persons.find((person) => person.first === 'Tim')!
    const [file] = await workspace.files({ 'neu.txt': `Zusammenfassung: Frau ${sandra.fakeLast}s Sohn ${tim.fakeFirst} schläft gut. ${sandra.fakeFirst.toUpperCase()} auch.` })
    const result = await workspace.engine.restore([file!.path], [project], () => {}, new AbortController().signal)
    const { readFile } = await import('node:fs/promises')
    expect(await readFile(result.files[0]!.output!, 'utf8')).toBe('Zusammenfassung: Frau Brunners Sohn Tim schläft gut. SANDRA auch.')
  })
})

describe('review', () => {
  it('shares an edited surname with the whole family', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Mutter: Petra Zumstein\nVater: Urs Zumstein' })
    const edited = persons.map((person, index) => (index === 0 ? { ...person, fakeLast: 'Hallenbarter' } : person))
    expect(workspace.engine.review(edited, []).persons.map((person) => person.fakeLast)).toEqual(['Hallenbarter', 'Hallenbarter'])
  })

  it('refuses a replacement that occurs in the documents or is used twice', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Frau Petra Zumstein und Herr Urs Brunner.' })
    const edit = (value: string) => workspace.engine.review(persons.map((person) => (person.last === 'Zumstein' ? { ...person, fakeLast: value } : person)), []).issues
    expect(edit('Brunner')).toMatchObject([{ field: 'fakeLast', level: 'error' }])
    expect(edit(persons.find((person) => person.last === 'Brunner')!.fakeLast)).toMatchObject([{ level: 'error' }])
    expect(edit('')).toMatchObject([{ level: 'error' }])
    expect(edit('Zwei Namen')).toMatchObject([{ level: 'error' }])
  })

  it('finds another first name after a change of gender', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Frau Petra Zumstein kam.' })
    const [before] = persons
    const { persons: after } = workspace.engine.suggest({ persons: [{ ...before!, gender: 'm' }], personId: before!.id }, [])
    expect(after[0]!.fakeFirst).not.toBe(before!.fakeFirst)
    expect(after[0]!.fakeLast).toBe(before!.fakeLast)
  })

  it('adds a person by hand and counts the occurrences', async () => {
    const { persons } = await workspace.scan({ 'a.txt': 'Schnuggi kam mit Schnuggi zum Termin.' })
    const result = workspace.engine.addPerson({ persons, first: 'schnuggi', last: '', gender: 'f' }, [])
    expect(result.persons[0]).toMatchObject({ first: 'Schnuggi', count: 2, manual: true, enabled: true })
    expect(result.persons[0]!.fakeFirst).not.toBe('')
  })
})
