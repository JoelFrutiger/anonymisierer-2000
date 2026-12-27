import type { FileProblem } from '../../core/types'
import { fileNameOf } from '../lib/text'

export function ProblemList({ problems }: { problems: readonly FileProblem[] }) {
  return (
    <ul className="problem-list">
      {problems.map((problem, index) => (
        <li key={index}>
          <span className="problem-file" title={problem.file}>{fileNameOf(problem.file)}:</span> {problem.message}
        </li>
      ))}
    </ul>
  )
}
