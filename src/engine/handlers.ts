import type { Engine } from '../core/engine'
import type { EngineMethods, Handlers } from '../shared/rpc'

/** `getEngine`: resolves as soon as word lists and model are loaded. */
export function createHandlers(getEngine: () => Promise<Engine>): Handlers<EngineMethods> {
  return {
    async scan(request, { signal, onProgress }) {
      return (await getEngine()).scan(request, onProgress, signal)
    },
    async review({ persons, never }) {
      return (await getEngine()).review(persons, never)
    },
    async suggest({ suggestion, never }) {
      return (await getEngine()).suggest(suggestion, never)
    },
    async addPerson({ person, never }) {
      return (await getEngine()).addPerson(person, never)
    },
    async anonymize(request, { signal, onProgress }) {
      return (await getEngine()).anonymize(request, onProgress, signal)
    },
    async restore({ paths, projects }, { signal, onProgress }) {
      return (await getEngine()).restore(paths, projects, onProgress, signal)
    },
  }
}
