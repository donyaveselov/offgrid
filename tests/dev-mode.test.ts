import { expect, it } from 'vitest'
import { isDevMode } from '../src/main/dev-mode'

it.each([
  [undefined, [], true, false],
  [undefined, [], false, true],
  ['1', [], true, true],
  ['1 ', [], true, true],
  ['TRUE', [], true, true],
  ['', [], true, false],
  ['0', [], false, false],
  ['nonsense', [], true, false],
  [undefined, ['--dev-mode'], true, true],
  ['0', ['--dev-mode'], true, false]
])('OFFGRID_DEV_MODE=%s with %j, packaged %s gives %s', (value, argv, packaged, expected) => {
  expect(isDevMode({ OFFGRID_DEV_MODE: value }, argv, packaged)).toBe(expected)
})
