// @vitest-environment node
import { pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import { isFileUrl } from '../src/main/app-url'

const file = '/apps/b~1/[x] 100% y/index.html'

it.runIf(process.platform !== 'win32')('accepts the file however its URL is encoded', () => {
  expect(isFileUrl(pathToFileURL(file).href, file)).toBe(true)
  expect(isFileUrl('file:///apps/b~1/[x]%20100%25%20y/index.html#top', file)).toBe(true)
})
it('refuses everything else', () => {
  for (const url of ['file:///apps/other.html', 'https://example.com/apps/index.html', 'about:blank', '', 'file:///a%2Fb']) {
    expect(isFileUrl(url, file)).toBe(false)
  }
})
