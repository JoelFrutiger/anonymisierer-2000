import { useRef, useState } from 'react'
import { IconButton, Notice } from '../components/controls'
import { Screen } from '../components/Screen'
import { useAppState } from '../lib/app-state'
import { compareNames } from '../lib/persons'
import { quantity, readableError } from '../lib/text'

export function NeverListScreen() {
  const { neverList, neverListFailure, saveNeverList } = useAppState()
  const [text, setText] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const entered = text.split(/[,;\n]/).map((name) => name.trim().replace(/\s+/g, ' ')).filter(Boolean)

  async function save(names: string[]) {
    try {
      await saveNeverList(names)
      setFailure(null)
      return true
    } catch (error) {
      setFailure(readableError(error))
      return false
    }
  }

  async function add() {
    if (entered.length === 0) return
    if (await save([...new Set([...neverList, ...entered])])) setText('')
    input.current?.focus()
  }

  return (
    <Screen
      title="Nie anonymisieren"
      subtitle={neverList.length > 0 && quantity(neverList.length, 'Name', 'Namen')}
    >
      <div className="never">
        <p>
          Diese Namen bleiben in allen Dokumenten stehen, zum Beispiel Ihr eigener Name oder die Namen von Kolleginnen
          und Kollegen. Vorname, Nachname oder der ganze Name ist möglich.
        </p>
        <form
          className="never-form"
          onSubmit={(event) => {
            event.preventDefault()
            void add()
          }}
        >
          <textarea
            ref={input}
            className="text-field real-name"
            rows={Math.min(Math.max(text.split('\n').length, 1), 6)}
            placeholder="Namen, getrennt durch Komma oder Zeile"
            aria-label="Namen hinzufügen, getrennt durch Komma oder Zeile"
            autoComplete="off"
            spellCheck={false}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.shiftKey) return
              event.preventDefault()
              void add()
            }}
          />
          <button type="submit" className="button button-primary" disabled={entered.length === 0}>Hinzufügen</button>
        </form>
        {neverListFailure && (
          <Notice tone="error"><strong>Die Liste konnte nicht geladen werden.</strong> {neverListFailure}</Notice>
        )}
        {failure && <Notice tone="error"><strong>Die Liste konnte nicht gespeichert werden.</strong> {failure}</Notice>}
        {neverList.length > 0 && (
          <ul className="never-list" aria-label="Namen, die nie anonymisiert werden">
            {neverList.toSorted(compareNames).map((name) => (
              <li key={name}>
                <span className="real-name">{name}</span>
                <IconButton
                  icon="close"
                  label={`${name} entfernen`}
                  onClick={() => void save(neverList.filter((other) => other !== name))}
                />
              </li>
            ))}
          </ul>
        )}
        {neverList.length === 0 && !neverListFailure && <p className="quiet">Die Liste ist leer.</p>}
      </div>
    </Screen>
  )
}
