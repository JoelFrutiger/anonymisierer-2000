import type { Confidence, FileProblem, Gender, Occurrence, Person, SourceFile, Variant } from '../../core/types'

/** Invented sample data for work on the interface without the engine. */

export const SAMPLE_FOLDER = '/Users/praxis/Documents/Berichte 2026'

const SAMPLE_FILES: readonly [relative: string, size: number][] = [
  ['Anamnese Familie Keller.docx', 84_210],
  ['Verlauf Keller Februar.docx', 41_870],
  ['Abklärung Krasniqi.pdf', 1_284_300],
  ['Austrittsbericht Klinik Südhang.pdf', 642_100],
  ['Schule/Schulbericht 4b.docx', 58_330],
  ['Schule/Notenliste.xlsx', 23_940],
  ['Schule/Protokoll Runder Tisch vom 14. Januar mit Schulleitung und Heilpädagogik.docx', 77_120],
  ['Kontakte.csv', 1_904],
  ['Überweisung.rtf', 12_480],
  ['WISC-V Auswertung.xlsx', 38_760],
  ['Gesprächsnotizen.txt', 640],
  ['Fallvorstellung Team.pptx', 3_480_000],
  ['Elterngespräch.odt', 29_110],
  ['Befund alt.doc', 96_400],
]

export const sampleFiles: SourceFile[] = SAMPLE_FILES.map(([relative, size]) => ({
  path: `${SAMPLE_FOLDER}/${relative}`,
  relative,
  size,
}))

export const sampleRejected: FileProblem[] = [
  { file: 'Scan Zuweisung.jpg', message: 'Bilder enthalten keinen lesbaren Text. Bitte zuerst mit Texterkennung (OCR) umwandeln.' },
  { file: 'Notizen.pages', message: 'Pages-Dokumente können nicht gelesen werden. Bitte als Word- oder PDF-Datei exportieren.' },
]

type SamplePerson = [
  first: string, last: string, gender: Gender, fakeFirst: string, fakeLast: string, count: number,
  confidence?: Confidence, reasons?: string[], variants?: [text: string, part: string, count: number][],
]

const SAMPLE_PERSONS: SamplePerson[] = [
  ['Anna', 'Keller', 'f', 'Petra', 'Hofmann', 64, 'high', ['Anrede «Frau»', 'Vorname in der Namensliste'], [['Kellr', 'Keller', 2], ['Kellers', 'Keller', 5], ['Ana', 'Anna', 1]]],
  ['Beat', 'Keller', 'm', 'Markus', 'Hofmann', 38, 'high', ['Anrede «Herr»', 'gleicher Nachname wie Anna Keller']],
  ['Lena', 'Keller', 'f', 'Nadia', 'Hofmann', 112, 'high', ['Vorname in der Namensliste', 'gleicher Nachname wie Anna Keller'], [['Lena', 'Lena', 3], ['Lenchen', 'Lena', 2]]],
  ['Tim', 'Keller', 'm', 'Fabian', 'Hofmann', 21, 'high', ['Vorname in der Namensliste', 'gleicher Nachname wie Anna Keller']],
  ['Arben', 'Krasniqi', 'm', 'Dardan', 'Berisha', 47, 'high', ['Anrede «Herr»', 'Sprachmodell'], [['Krasnici', 'Krasniqi', 4]]],
  ['Drita', 'Krasniqi', 'f', 'Vlora', 'Berisha', 33, 'high', ['Anrede «Frau»', 'Sprachmodell']],
  ['Reto', 'Zbinden', 'm', 'Urs', 'Aebischer', 18, 'high', ['Titel «Dr. med.»', 'Nachname in der Namensliste']],
  ['Hans-Peter', 'Müller', 'm', 'Karl-Heinz', 'Graber', 26, 'high', ['Anrede «Herr»', 'Vorname in der Namensliste'], [['Mülller', 'Müller', 2], ['Mueller', 'Müller', 6], ['Hanspeter', 'Hans-Peter', 3]]],
  ['Fatima', 'El-Amin', 'f', 'Samira', 'Haddad', 15, 'medium', ['Sprachmodell']],
  ['Thi Lan', 'Nguyen', 'f', 'Minh Anh', 'Pham', 12, 'medium', ['Sprachmodell', 'Name in Tabellenspalte «Klient/in»']],
  ['Marie-Louise', 'de Montmollin-Dubois', 'f', 'Anne-Catherine', 'von Wattenwyl-Favre', 9, 'high', ['Anrede «Mme»', 'Vorname in der Namensliste']],
  ['João', 'Ferreira', 'm', 'Tiago', 'Carvalho', 14, 'high', ['Anrede «Herr»']],
  ['Elif', 'Yıldırım', 'f', 'Zeynep', 'Aydın', 8, 'medium', ['Sprachmodell'], [['Yildirim', 'Yıldırım', 5]]],
  ['', 'Wyss', 'f', '', 'Brunner', 11, 'high', ['Anrede «Frau»']],
  ['Luca', '', 'm', 'Nico', '', 19, 'high', ['Vorname in der Namensliste', 'steht nach «mein Bruder»']],
  ['Selina', 'Baumgartner', 'f', 'Corinne', 'Siegenthaler', 7, 'high', ['Unterschrift am Schluss des Berichts']],
  ['Zoran', 'Petrović', 'm', 'Milan', 'Jovanović', 5, 'medium', ['Sprachmodell']],
  ['Kim', 'Aeschlimann', 'u', 'Robin', 'Oberholzer', 6, 'medium', ['Nachname in der Namensliste']],
  ['', 'Sommer', 'u', '', 'Hartmann', 4, 'low', ['Nachname in der Namensliste, auch ein gewöhnliches Wort']],
  ['Rosa', '', 'f', 'Klara', '', 3, 'low', ['Vorname in der Namensliste, auch eine Farbe']],
  ['', 'Bern', 'u', '', 'Lüthi', 2, 'low', ['Nachname in der Namensliste, auch ein Ort']],
  ['Mark', '', 'm', 'Jonas', '', 2, 'low', ['Vorname in der Namensliste, auch eine Währung']],
  ['Wolf', 'Graf', 'm', 'Stefan', 'Moser', 1, 'low', ['Zwei Wörter mit grossem Anfangsbuchstaben']],
]

const CONTEXTS: readonly [before: string, after: string][] = [
  ['Im Erstgespräch vom 14. Januar berichtet ', ', die Schlafprobleme hätten nach dem Umzug begonnen und seien'],
  ['Die Mutter gibt an, dass ', ' seit dem Kindergarten sehr zurückhaltend sei und sich in Gruppen'],
  ['Teilnehmende: ', ', Schulische Heilpädagogik, Klassenlehrperson 4b'],
  ['Wir danken für die Zuweisung von ', ' und berichten über die ambulante Behandlung in unserer Praxis'],
  ['Auf Nachfrage verneint ', ' Suizidgedanken klar und glaubhaft. Der Antrieb ist'],
  ['', ' erscheint pünktlich zum Termin, wirkt wach und in allen Qualitäten orientiert.'],
  ['Telefonat mit ', ' betreffend Medikation und Kontrolltermin im März'],
  ['Die Testleistungen von ', ' liegen im Durchschnitt der Altersgruppe, mit Stärken im'],
]

const FIRST_NAMES: Record<'m' | 'f', readonly string[]> = {
  f: ['Sandra', 'Nicole', 'Lea', 'Mia', 'Ursula', 'Verena', 'Laura', 'Aylin', 'Chiara', 'Sophie', 'Ivana', 'Noemi', 'Claudia', 'Ruth', 'Sara'],
  m: ['Daniel', 'Peter', 'Noah', 'Jan', 'Stefan', 'Werner', 'Matteo', 'Emre', 'Lukas', 'Samuel', 'Goran', 'Elias', 'Andreas', 'Kurt', 'David'],
}
const SURNAMES = [
  'Meier', 'Schmid', 'Huber', 'Weber', 'Steiner', 'Fischer', 'Gerber', 'Frei', 'Roth', 'Suter', 'Kunz', 'Widmer',
  'Bianchi', 'Rossi', 'Demir', 'Kaya', 'Hoxha', 'Marković', 'Silva', 'Perret', 'Favre', 'Zimmermann', 'Zürcher', 'Lehmann',
]
const FAKE_SURNAMES = SURNAMES.map((_, index) => [
  'Ammann', 'Bachmann', 'Christen', 'Egger', 'Flückiger', 'Gasser', 'Hess', 'Imhof', 'Jost', 'Kaufmann', 'Leuenberger', 'Marti',
  'Conti', 'Ricci', 'Çelik', 'Şahin', 'Gashi', 'Nikolić', 'Santos', 'Rochat', 'Monnier', 'Odermatt', 'Portmann', 'Rüegg',
][index]!)

export const REPLACEMENT_FIRST_NAMES: Record<Gender, readonly string[]> = {
  f: ['Miriam', 'Tanja', 'Regula', 'Bettina', 'Alina', 'Jasmin', 'Helena', 'Franziska'],
  m: ['Patrick', 'Simon', 'Rolf', 'Bruno', 'Adrian', 'Manuel', 'Oliver', 'Philipp'],
  u: ['Alex', 'Sascha', 'Dominique', 'Andrea', 'Nikola', 'Charlie'],
}
export const REPLACEMENT_SURNAMES = ['Kälin', 'Bühler', 'Vogt', 'Arnold', 'Tanner', 'Furrer', 'Schärer', 'Zaugg', 'Lanz']

function occurrencesOf(name: string, count: number): Occurrence[] {
  return Array.from({ length: Math.min(count, 20) }, (_, index) => {
    const [before, after] = CONTEXTS[(index + name.length) % CONTEXTS.length]!
    const file = sampleFiles[(index * 3 + name.length) % sampleFiles.length]!
    return { file: file.relative, before, match: name, after }
  })
}

function toPerson(sample: SamplePerson, index: number): Person {
  const [first, last, gender, fakeFirst, fakeLast, count, confidence = 'high', reasons = [], variants = []] = sample
  return {
    id: `person-${index + 1}`,
    first, last, gender, fakeFirst, fakeLast, count, confidence, reasons,
    enabled: confidence !== 'low',
    variants: variants.map(([text, part, found]): Variant => ({ text, part, count: found, enabled: true })),
    occurrences: occurrencesOf([first, last].filter(Boolean).join(' '), count),
  }
}

export function samplePersons(total = SAMPLE_PERSONS.length): Person[] {
  const generated = Array.from({ length: Math.max(0, total - SAMPLE_PERSONS.length) }, (_, index): SamplePerson => {
    const gender = index % 2 === 0 ? 'f' : 'm'
    const surname = Math.floor(index / 3) % SURNAMES.length
    const names = FIRST_NAMES[gender]
    const replacements = REPLACEMENT_FIRST_NAMES[gender]
    return [
      names[Math.floor(index / 2) % names.length]!, SURNAMES[surname]!, gender,
      replacements[(index * 5) % replacements.length]!, FAKE_SURNAMES[surname]!, 1 + (index * 7) % 40,
      index % 11 === 0 ? 'low' : 'high', ['Vorname in der Namensliste'],
    ]
  })
  return [...SAMPLE_PERSONS, ...generated].slice(0, total).map(toPerson)
}
