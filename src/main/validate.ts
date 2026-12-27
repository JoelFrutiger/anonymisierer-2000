/** Checks what the window sends. Unknown properties are dropped. */
import { isAbsolute } from 'node:path'
import type { Folders, Occurrence, Person, SourceFile, Variant } from '../core/types'
import type { AnonymizeRequest, NameSuggestionRequest, NewPersonRequest, NewProjectRequest, RestoreRequest } from '../shared/api'
import { UserError } from '../shared/errors'
import type { RemoteApi } from '../shared/ipc'
import { isProjectId } from './store'

type Check<Type> = (value: unknown) => Type

function invalid(): never {
  throw new UserError('Ungültige Anfrage.')
}

const matching = <Type>(test: (value: unknown) => boolean): Check<Type> => (value) => (test(value) ? (value as Type) : invalid())

const string = matching<string>((value) => typeof value === 'string')
const boolean = matching<boolean>((value) => typeof value === 'boolean')
const amount = matching<number>((value) => Number.isSafeInteger(value) && (value as number) >= 0)
const oneOf = <Type extends string>(...options: Type[]): Check<Type> => matching((value) => options.includes(value as Type))
const text = (test: (value: string) => boolean): Check<string> => matching((value) => typeof value === 'string' && test(value))
const nullable = <Type>(check: Check<Type>): Check<Type | null> => (value) => (value === null ? null : check(value))

const list = <Type>(check: Check<Type>): Check<Type[]> => (value) => (Array.isArray(value) ? value.map((item) => check(item)) : invalid())

const nonEmpty = <Type>(check: Check<Type[]>): Check<Type[]> => (value) => {
  const items = check(value)
  return items.length > 0 ? items : invalid()
}

/** A key missing here is a type error, so new properties cannot get lost unnoticed. */
function object<Type extends object>(
  checks: { [Key in keyof Type as undefined extends Type[Key] ? never : Key]: Check<Type[Key]> },
  optional: { [Key in keyof Type as undefined extends Type[Key] ? Key : never]-?: Check<NonNullable<Type[Key]>> },
): Check<Type> {
  return (value) => {
    if (typeof value !== 'object' || value === null) return invalid()
    const source = value as Record<string, unknown>
    const result: Record<string, unknown> = {}
    for (const [key, check] of Object.entries<Check<unknown>>(checks)) result[key] = check(source[key])
    for (const [key, check] of Object.entries<Check<unknown>>(optional)) {
      if (source[key] !== undefined) result[key] = check(source[key])
    }
    return result as Type
  }
}

const absolutePath = text((value) => isAbsolute(value) && !value.includes('\0'))
const projectId = text(isProjectId)

/** Becomes a path below the output folder and must stay there. */
const relativePath = text(
  (value) => value !== '' && !value.includes('\0') && !isAbsolute(value) && !value.split(/[\\/]/).includes('..'),
)

const sourceFile = object<SourceFile>({ path: absolutePath, relative: relativePath, size: amount }, {})
const gender = oneOf('m', 'f', 'u')
const variant = object<Variant>({ text: string, part: string, count: amount, enabled: boolean }, { manual: boolean })
const occurrence = object<Occurrence>({ file: string, before: string, match: string, after: string }, {})

const person = object<Person>(
  {
    id: string,
    first: string,
    last: string,
    gender,
    fakeFirst: string,
    fakeLast: string,
    enabled: boolean,
    confidence: oneOf('high', 'medium', 'low'),
    reasons: list(string),
    count: amount,
    variants: list(variant),
    occurrences: list(occurrence),
  },
  { manual: boolean },
)

const suggestionRequest = object<NameSuggestionRequest>({ persons: list(person), personId: string }, {})
const newPersonRequest = object<NewPersonRequest>({ persons: list(person), first: string, last: string, gender }, {})
const restoreRequest = object<RestoreRequest>({ paths: nonEmpty(list(absolutePath)), projectId: nullable(projectId) }, {})
const anonymizeRequest = object<AnonymizeRequest>(
  {
    files: nonEmpty(list(sourceFile)),
    persons: list(person),
    projectId,
  },
  {},
)
const folders = object<Folders>({ anonymized: absolutePath, restored: absolutePath }, {})
const newProjectRequest = object<NewProjectRequest>({ title: string, baseFolders: folders }, {})

function args<Args extends unknown[]>(...checks: { [Index in keyof Args]: Check<Args[Index]> }): Check<Args> {
  return (value) => checks.map((check, index) => check((value as unknown[])[index])) as Args
}

/** One check per method for its list of arguments. */
export const ARGUMENT_CHECKS: { [Method in keyof RemoteApi]: Check<Parameters<RemoteApi[Method]>> } = {
  chooseFiles: args(),
  chooseFolder: args(),
  expand: args(list(string), oneOf('anonymize', 'restore')),
  scan: args(nonEmpty(list(sourceFile)), projectId),
  review: args(list(person)),
  suggest: args(suggestionRequest),
  addPerson: args(newPersonRequest),
  anonymize: args(anonymizeRequest),
  restore: args(restoreRequest),
  cancel: args(),
  setUnusedReview: args(boolean),
  listProjects: args(),
  getProject: args(projectId),
  createProject: args(newProjectRequest),
  renameProject: args(projectId, string),
  relocateProject: args(projectId, folders),
  deleteProject: args(projectId),
  getBaseFolders: args(),
  setBaseFolders: args(folders),
  getNeverList: args(),
  setNeverList: args(list(string)),
  reveal: args(absolutePath),
}
