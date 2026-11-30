/**
 * Splits markdown into blocks that render independently. While an answer
 * streams only its last block changes, so every finished block stays memoized.
 * Lists, quotes and indented text are kept together: splitting them would change
 * how they render. Link and footnote definitions apply to the whole text, so a
 * source that has any stays in one piece.
 */
export function splitBlocks(source: string): string[] {
  const blocks: string[] = []
  let current: string[] = []
  let fence: string | null = null
  let blank = false

  for (const line of source.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    const continues = /^(\s|[-*+] |\d+[.)] |>|\|)/.test(line)
    if (fence === null && blank && line !== '' && !continues) {
      blocks.push(current.join('\n'))
      current = []
    }
    if (fence === null && /^[\s>]*\[(?:\\.|[^\]\\])+\]:/.test(line)) return [source]
    if (mark) {
      const run = mark[1]!
      if (fence === null) fence = run
      else if (run[0] === fence[0] && run.length >= fence.length && mark[2]!.trim() === '') fence = null
    }
    current.push(line)
    blank = fence === null && line.trim() === ''
  }
  if (current.some((line) => line !== '')) blocks.push(current.join('\n'))
  return blocks
}
