/** Fixed vocabulary of German (and a little French, Italian, English) around names. All keys are folded. */
import type { Gender } from '../types'
import { fold } from './words'

const keys = (list: string) => new Set(list.trim().split(/\s+/).map(fold))

export const SALUTATIONS = new Map<string, Gender>([
  ['herr', 'm'], ['herrn', 'm'], ['hr', 'm'], ['hrn', 'm'], ['monsieur', 'm'], ['signor', 'm'], ['signore', 'm'], ['mister', 'm'], ['mr', 'm'],
  ['frau', 'f'], ['fr', 'f'], ['fraeulein', 'f'], ['frl', 'f'], ['madame', 'f'], ['mme', 'f'], ['mademoiselle', 'f'], ['mlle', 'f'],
  ['signora', 'f'], ['sig.ra', 'f'], ['mrs', 'f'], ['ms', 'f'], ['miss', 'f'],
  ['familie', 'u'], ['fam', 'u'], ['eheleute', 'u'], ['ehepaar', 'u'], ['geschwister', 'u'],
])

/** Academic titles between a salutation and a name; on their own they announce a name, too. */
export const TITLES = keys(`dr dres prof professor professorin doktor doktorin med phil rer nat iur jur dent vet pd msc bsc lic dipl
  ing psych habil theol oec hc h c mag pharm sc mult univ priv doz pract prakt oa oae aa ltd md mba fmh fsp`)

/** Shortened first names: "Ch. Huber", "Th. Keller". The surname follows as after a title. */
export const SHORT_FIRST_NAMES = keys('ch th ph chr hp hj hs jos joh')

/** Words after which a name follows, with the gender they imply. */
export const ROLES = new Map<string, Gender>([
  ...pairs('m', `patient patienten klient klienten vater vaters kindsvater kindsvaters stiefvater grossvater grossvaters schwiegervater sohn sohnes
    stiefsohn enkel bruder bruders halbbruder zwillingsbruder onkel neffe neffen cousin ehemann ehemannes exmann freund freundes partner partners
    lebenspartner lebensgefaehrte lebensgefaehrten hausarzt hausarztes psychiater psychotherapeut therapeut therapeuten oberarzt assistenzarzt
    chefarzt psychologe psychologen lehrer beistand beistandes arbeitgeber vorgesetzter vorgesetzten kollege kollegen pfleger nachbar junge schwager
    opa grosspapa papa verlobter verlobten`),
  ...pairs('f', `patientin klientin mutter kindsmutter stiefmutter grossmutter schwiegermutter tochter stieftochter enkelin schwester halbschwester
    zwillingsschwester tante nichte cousine ehefrau exfrau freundin partnerin lebenspartnerin lebensgefaehrtin hausaerztin psychiaterin
    psychotherapeutin therapeutin oberaerztin assistenzaerztin chefaerztin aerztin psychologin lehrerin beistaendin vorgesetzte kollegin pflegerin nachbarin
    schwaegerin oma grossmama mama verlobte`),
  ...pairs('u', `kind kindes baby zwilling zwillinge kinder toechter soehne brueder schwestern enkelkind patenkind eltern grosseltern namens genannt`),
])

function pairs(gender: Gender, list: string): [string, Gender][] {
  return [...keys(list)].map((key) => [key, gender])
}

/** Capitalised words that follow a salutation or start a sentence but are never a name. */
export const NOT_NAMES = keys(`der die das dem den des ein eine einer eines einem einen er sie es ich wir ihr ihre ihrer ihrem ihren ihres sein seine seiner
  seinem seinen seines mein meine meiner unser unsere euer man und oder aber sowie auch als am an auf aus bei beim bis da damit dann dass dazu deren dessen
  dies diese dieser dieses diesem diesen doch dort durch etwa fuer gegen hat hatte heute hier hinter im in ins ist ja je jede jeder jedes jetzt kein keine
  keinen keiner mit nach nachdem nein nicht noch nun nur ob ohne seit seitdem sich sind so sobald sogar ueber um unter vom von vor waehrend war waren was weil
  wenn wer werden wie wird wo wurde wurden zu zudem zum zur zuvor zwar zwischen gemaess laut trotz wegen aktuell bisher danach daneben insgesamt mehrere
  viele alle anfang mitte ende montag dienstag mittwoch donnerstag freitag samstag sonntag januar februar maerz april mai juni juli september
  oktober november dezember feb apr jun jul aug sep sept okt nov dez
  name vorname nachname familienname geburtsdatum geburtstag adresse strasse telefon mobile email mail datum ort alter geschlecht weiblich maennlich beruf
  zivilstand diagnose diagnosen befund befunde anamnese therapie medikation medikamente beurteilung verlauf procedere empfehlung bericht betreff anlass
  jahre jahr monate monat wochen woche tage tag uhr seite tel fax plz nr ahv iv kvg uvg krankenkasse versicherung
  klinik spital praxis zentrum abteilung station ambulatorium kesb schule kindergarten universitaet universitaetsspital kantonsspital amt
  kollege kollegin kollegen patient patientin klient klientin mutter vater oberarzt oberaerztin assistenzarzt assistenzaerztin chefarzt chefaerztin
  arzt aerztin psychologe psychologin psychotherapeut psychotherapeutin therapeut therapeutin pfarrer pfarrerin direktor direktorin praesident praesidentin
  bundesrat bundesraetin richterin anwalt anwaeltin rechtsanwalt rechtsanwaeltin lehrer lehrerin nachbar nachbarin
  gruss mfg aw wg fwd lg vg hg glg explorand explorandin exploranden proband probandin beschwerdefuehrer beschwerdefuehrerin docteur directrice directeur
  combox grosi grosspapi varia mo mi sa
  sehr geehrter geehrte geehrten liebe lieber guten freundliche gruesse freundlichen gruessen
  kanton stadt gemeinde schweiz deutschland oesterreich europa gott google whatsapp
  mio mrd ery leuko deutsch englisch franzoesisch italienisch spanisch tuerkisch albanisch arabisch farsi dari tigrinya urdu paschtu tamil kurdisch
  epouse mari femme fils fille pere mere marito moglie figlio figlia padre madre`)

/** Frequent words of French and Italian texts; several of them tell the language. */
export const FOREIGN_WORDS = keys('le les des et est une elle au aux du sur pour avec dans qui que son sa ses che di il per una con non della sono anche ha e')

/** The end of a name for a street or an institution: "Robert-Koch-Strasse", "Klara-Spital"; `PLACE_WORDS` as whole words. */
export const PLACE_WORDS = /^(?:strasse|str|platz|gasse|weg|allee|ring|ufer|bruecke|park|hof|haus|schule|gymnasium|klinik|klinikum|spital|krankenhaus|institut|universitaet|stiftung|zentrum|heim|kirche|kapelle)$/
export const PLACE_ENDINGS = /(?:strasse|str|platz|gasse|weg|allee|ring|ufer|bruecke|park|hof|haus|schule|gymnasium|klinik|klinikum|spital|krankenhaus|institut|universitaet|stiftung|zentrum|heim|kirche|kapelle)$/

/** Words of the list above that are surnames as well; they count as such after "Frau", a first name or in a form field. */
export const ALSO_SURNAMES = keys('freund schwager bruder freitag sonntag montag samstag kind junge enkel lieber mutter vater papa mama cousin mai april maerz alter deutsch weil')
/** Likewise first names: "Frau Mai Nguyen". */
export const ALSO_FIRST_NAMES = keys('mai juli april mari mio')

/** Words directly before a noun that show that an ambiguous word is not used as a name: "der Koch", "im Winter". */
export const DETERMINERS = keys(`der die das den dem des ein eine einen einem einer eines kein keine keinen keinem keiner keines mein meine meinen meinem meiner
  sein seine seinen seinem seiner seines ihre ihren ihrem ihrer ihres unser unsere unserem unseren jeder jede jedes jeden jedem dieser diese dieses diesen
  diesem welche welcher welches gelernter gelernte ehemaliger ehemalige pensionierter pensionierte selbstaendiger zum zur beim am im ins vom als manche solche`)
/** "als Koch im Restaurant" is an occupation, "als Koch anrief" a person. */
export const AFTER_OCCUPATIONS = keys('im in an am auf bei beim und oder mit von vom zu zur zum fuer seit')

export const BEFORE_PLACES = keys('in aus nach richtung kanton stadt gemeinde raum region')
export const BEFORE_MONTHS = keys('im anfang mitte ende seit ab bis und oder vom per monat')

/** Former occupations that are practically always a surname today, in spite of the article: "der Müller". */
export const ALWAYS_NAMES = keys(`mueller schneider weber schmid schmied schmidt wagner zimmermann gerber kessler schuster sutter suter ziegler seiler sattler
  huber hofer meier meyer maier kaufmann schaefer krueger zimmerli widmer lehmann schulz schulze bader binder drechsler wirz`)

/** What follows an eponym if a disease, sign or test is meant: "Beck-Depressions-Inventar". */
export const AFTER_EPONYMS = keys(`syndrom syndroms syndrome krankheit krankheiten erkrankung test tests testung skala skalen inventar index score scores
  zeichen reflex reflexe demenz lymphom thyreoiditis manoever versuch probe klassifikation kriterien fragebogen depressions depression
  angst intelligenztest matrizen trias quotient phaenomen kontraktur gelenk sehne anfall anfaelle epilepsie typ stadium operation methode matrix
  hernie fraktur infektion autismus diagnostik ulkus tumor sarkom zelle zellen zyste`)
export const BEFORE_EPONYMS = keys('morbus syndrom m test skala zeichen krankheit phaenomen')

export interface Label { field: 'full' | 'first' | 'last'; gender: Gender }

/** Form labels: "Name:", "Patientin:", "Hausarzt:". */
export function labelOf(text: string): Label | null {
  const key = fold(text).replace(/\s*[:：]\s*$/, '').replace(/\s*(?:\/-?\s*in(?:nen)?|\/r|\/n|\(in\)|\(r\)|:in|\*in|\/ ?-?aerztin)\b/g, '').replace(/[()*]/g, ' ').replace(/\s+/g, ' ').trim()
  if (key.length > 60) return null
  const direct = LABELS.get(key)
  if (direct) return direct
  // "Name der Mutter", "Name des Kindes", "Vorname Vater"
  const composed = /^(name|namen|vorname|nachname|vor- und nachname|name und vorname|name, vorname) (?:(?:der|des|vom|von) )?(\S+)$/.exec(key)
  if (composed) {
    const base = LABELS.get(composed[1]!)
    const role = ROLES.get(composed[2]!)
    if (base && role) return { field: base.field, gender: role }
  }
  return null
}

const LABELS = new Map<string, Label>()
const addLabels = (field: Label['field'], gender: Gender, list: string) => {
  for (const label of list.split('|')) LABELS.set(fold(label.trim()), { field, gender })
}
addLabels('last', 'u', 'nachname|familienname|zuname|geburtsname|ledigname|lediger name|nom|cognome|surname|last name|name (nachname)')
addLabels('first', 'u', 'vorname|vornamen|rufname|prénom|nome|first name|kosename|spitzname')
addLabels('full', 'u', `name|namen|vor- und nachname|vorname und nachname|vorname nachname|nachname vorname|name vorname|name, vorname|nachname, vorname|name und vorname
  |name/vorname|name / vorname|vorname/name|vorname / name|vorname, name|patientenname|name patient|versicherte person|versicherte|versicherter|versicherter name|kind|kinder|eltern|geschwister|erziehungsberechtigte
  |kontaktperson|bezugsperson|bezugspersonen|ansprechperson|notfallkontakt|angehörige|zuweiser|zuweisung durch|zugewiesen durch|überweiser|überweisung durch|verfasser|verfasst von|autor|autoren|erstellt von
  |unterzeichnet|unterschrift|visum|untersucher|untersuchung durch|untersucht durch|durchgeführt von|behandelnde person|behandler|teilnehmende|teilnehmer|anwesend|anwesende|kopie an|kopie|geht an|verteiler
  |betrifft|betreff|betr.|re|für|von|an|gesetzliche vertretung|vormund|zuständig|fallführung|referent|gutachter|exploration durch|begutachtet durch|dolmetscher|schulleitung|lehrperson|klassenlehrperson|arbeitgeber|mitarbeiter|person|personen|klienten|patienten`)
for (const [role, gender] of ROLES) if (!LABELS.has(role)) LABELS.set(role, { field: 'full', gender })
addLabels('full', 'm', 'arzt|leitender arzt|gutachter|psychologe|therapeut|beistand')
addLabels('full', 'f', 'ärztin|leitende ärztin|gutachterin|psychologin|therapeutin|beiständin|untersucherin|verfasserin|zuweiserin|autorin|versicherte')
