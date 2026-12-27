import type { RestoreResult } from '../../core/types'

/** Brings the result of another attempt with some of the documents into the result on screen. */
export function withRetried(result: RestoreResult, retried: RestoreResult): RestoreResult {
  const newer = new Map(retried.files.map((file) => [file.source, file]))
  return {
    files: result.files.map((file) => newer.get(file.source) ?? file),
    restored: addUp([...result.restored, ...retried.restored], ({ fake, real }) => `${fake}/${real}`),
    suspicious: addUp([...result.suspicious, ...retried.suspicious], ({ text, similarTo }) => `${text}/${similarTo}`),
  }
}

/** One row per key with the sum of the counts, most frequent first. */
function addUp<Row extends { count: number }>(rows: readonly Row[], keyOf: (row: Row) => string): Row[] {
  const sums = new Map<string, Row>()
  for (const row of rows) {
    const before = sums.get(keyOf(row))?.count ?? 0
    sums.set(keyOf(row), { ...row, count: before + row.count })
  }
  return [...sums.values()].toSorted((a, b) => b.count - a.count)
}
