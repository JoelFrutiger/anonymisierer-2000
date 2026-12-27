import { Icon } from './Icon'
import { formatNumber } from '../lib/text'

interface NameTableProps {
  rows: readonly { fake: string; real: string; count: number }[]
  /** Heading of the last column, e.g. "Ersetzt". */
  countLabel: string
}

/** Replacement on the left, real name on the right: the direction in which names are put back. */
export function NameTable({ rows, countLabel }: NameTableProps) {
  return (
    <table className="name-table">
      <thead>
        <tr>
          <th scope="col">Ersatzname</th>
          <th aria-label="steht für" />
          <th scope="col">Echter Name</th>
          <th scope="col" className="numeric">{countLabel}</th>
        </tr>
      </thead>
      <tbody>
        {/* Two persons can share all names, e.g. a couple known by its surname only. */}
        {rows.map((row, index) => (
          <tr key={index}>
            <td className="replacement-name">{row.fake}</td>
            <td className="arrow"><Icon name="arrowRight" /></td>
            <td className="real-name">{row.real}</td>
            <td className="numeric">{formatNumber(row.count)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
