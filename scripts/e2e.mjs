// Drives the real app with a real model: download, pause, resume, chat, stop, restart, delete.
// Usage: node scripts/e2e.mjs [path to a packaged executable]
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { _electron } from 'playwright-core'

const packaged = process.argv[2]
const dataDir = process.env.E2E_DATA_DIR ?? mkdtempSync(path.join(os.tmpdir(), 'offgrid-e2e-'))
const shots = process.env.E2E_SHOTS
if (shots) mkdirSync(shots, { recursive: true })

const problems = []
async function launch(devMode = '1') {
  const env = { ...process.env, OFFGRID_DATA_DIR: dataDir, OFFGRID_DEV_MODE: devMode }
  // Without this Playwright forces the light theme.
  const colorScheme = null
  const app = await _electron.launch(packaged
    ? { executablePath: path.resolve(packaged), env, colorScheme }
    : { executablePath: createRequire(import.meta.url)('electron'), args: ['.'], env, colorScheme })
  if (process.env.E2E_VERBOSE) for (const stream of [app.process().stdout, app.process().stderr]) stream.on('data', (chunk) => process.stdout.write(`  | ${chunk}`))
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`) })
  return { app, page }
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
const step = (name) => console.log(`- ${name}`)
const modelRow = (page, name) => page.locator('.model').filter({ has: page.getByRole('heading', { name }) })

async function ask(page, text) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  await page.keyboard.press('Enter')
}
async function finished(page, count) {
  await page.waitForFunction((n) => document.querySelectorAll('.message.assistant footer').length === n && !document.querySelector('[aria-busy=true]'), count, { timeout: 180_000 })
}

let { app, page } = await launch('0')
try {
  step('without dev mode diagnostics are hidden and refused')
  await page.getByRole('button', { name: 'Settings', exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Diagnostics', exact: true }).count(), 0)
  assert.match(await page.evaluate(() => window.offgrid.call('diagnostics:log').then(() => 'allowed', (error) => error.message)), /dev mode/)
  await app.close();
  ({ app, page } = await launch())
  await page.getByRole('button', { name: 'Diagnostics', exact: true }).waitFor()

  step('first run offers a model')
  await page.getByRole('heading', { name: 'A chat that never leaves this device' }).waitFor()
  await shot(page, '01-first-run')

  step('security: the page has no Node access')
  assert.equal(await page.evaluate(() => typeof window.require + typeof window.process), 'undefinedundefined')

  step('models show a memory estimate')
  await page.getByRole('button', { name: 'Models', exact: true }).click()
  const row = modelRow(page, 'Qwen3 0.6B')
  // The first estimate on a machine fetches a small model description from the peer-to-peer registry.
  const fitStart = Date.now()
  await row.getByText(/Fits|Tight|unknown/).waitFor({ timeout: 120_000 })
  console.log(`  first estimate after ${((Date.now() - fitStart) / 1000).toFixed(1)} s`)
  await modelRow(page, 'Qwen3 8B').getByText(/Fits|Tight|unknown/).waitFor({ timeout: 60_000 })
  await shot(page, '02-models')

  step('download, pause, resume')
  await row.getByRole('button', { name: 'Download' }).click()
  await page.waitForFunction(() => Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')) >= 5, undefined, { timeout: 120_000 })
  await shot(page, '03-downloading')
  await row.getByRole('button', { name: 'Pause' }).click()
  await row.getByText(/paused/).waitFor()
  const kept = Number(await row.getByRole('progressbar').getAttribute('aria-valuenow'))
  assert.ok(kept >= 5 && kept < 100, `kept ${kept}%`)

  step('a paused download survives a restart')
  await app.close();
  ({ app, page } = await launch())
  await page.getByRole('button', { name: 'Models', exact: true }).click()
  const again = modelRow(page, 'Qwen3 0.6B')
  await again.getByText(/paused/).waitFor()
  await again.getByRole('button', { name: 'Resume' }).click()

  step('the finished model loads by itself')
  await page.locator('.engine-line').getByText('Qwen3 0.6B on this device').waitFor({ timeout: 600_000 })

  step('streamed answer')
  await page.getByRole('button', { name: 'New chat' }).click()
  await page.getByRole('heading', { name: 'What do you want to work on?' }).waitFor()
  await shot(page, '04-welcome')
  await ask(page, 'Write a short Python function that reverses a string. Use a code block.')
  await finished(page, 1)
  const answer = await page.locator('.message.assistant').first().innerText()
  assert.match(answer, /tokens\/s/)
  await page.locator('.code .hljs-keyword').first().waitFor()
  await shot(page, '05-answer')

  step('follow-up remembers the chat')
  await ask(page, 'My favourite colour is teal. Reply with OK.')
  await finished(page, 2)
  await ask(page, 'What is my favourite colour? One word.')
  await finished(page, 3)
  assert.match(await page.locator('.message.assistant').last().innerText(), /teal/i)

  step('attachment reaches the model')
  await page.locator('input[type=file]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('The launch code word is BANANA.') })
  await page.locator('.composer .file-chip').waitFor()
  await ask(page, 'What is the launch code word in the file? One word.')
  await finished(page, 4)
  assert.match(await page.locator('.message.assistant').last().innerText(), /banana/i)

  step('stop keeps what was written')
  await ask(page, 'Write a detailed story about a lighthouse keeper, at least 1500 words, with many chapters.')
  await page.waitForFunction(() => (document.querySelector('[aria-busy=true] .markdown')?.textContent.length ?? 0) > 30, undefined, { timeout: 60_000 })
  await page.getByRole('button', { name: 'Stop' }).click()
  await finished(page, 5)
  assert.match(await page.locator('.message.assistant').last().innerText(), /stopped/)

  step('try again replaces the last answer')
  await page.getByRole('button', { name: 'Try again' }).click()
  await page.waitForFunction(() => document.querySelector('[aria-busy=true] .markdown')?.textContent.length > 5, undefined, { timeout: 60_000 })

  step('the answer keeps going while another chat is open')
  await page.getByRole('button', { name: 'New chat' }).click()
  await page.getByRole('heading', { name: 'What do you want to work on?' }).waitFor()
  await page.locator('.chat-open').first().click()
  // The model may be done by now; either way the whole answer has to be here.
  await page.locator('.message.assistant').nth(4).waitFor()
  await finished(page, 5)
  assert.ok((await page.locator('.message.assistant .markdown').last().innerText()).length > 20)

  step('thinking is shown separately')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('switch').check()
  await shot(page, '06-settings')
  await page.getByRole('button', { name: 'New chat' }).click()
  await ask(page, 'Is 17 prime? Answer in one sentence.')
  await finished(page, 1)
  await page.getByRole('button', { name: 'Thought it through' }).click()
  assert.ok((await page.locator('.thinking-text').innerText()).length > 20)
  assert.ok(!(await page.locator('.message.assistant .markdown').innerText()).includes('<think>'))
  await shot(page, '07-thinking')

  step('dark theme')
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByLabel('Theme').selectOption('dark')
  await page.locator('.chat-open').nth(1).click()
  await page.locator('.message.assistant').first().waitFor()
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).backgroundColor), 'rgb(23, 28, 40)')
  await page.locator('.messages').evaluate((el) => { el.scrollTop = 0 })
  await page.waitForTimeout(300)
  await shot(page, '08-dark')

  step('search looks inside messages')
  await page.getByLabel('Search chats').fill('teal')
  await page.waitForFunction(() => document.querySelectorAll('.chat-open').length === 1)
  await page.getByLabel('Search chats').fill('')

  step('chats, settings and the model come back after a restart')
  await app.close();
  ({ app, page } = await launch())
  await page.locator('.engine-line').getByText('Qwen3 0.6B on this device').waitFor({ timeout: 120_000 })
  assert.equal(await page.locator('.chat-open').count(), 2)

  step('deleting a chat removes its file and its prompt cache')
  const caches = path.join(dataDir, 'engine', '.qvac', 'kv-cache')
  const cachesBefore = readdirSync(caches).length
  assert.equal(cachesBefore, 2)
  const before = readdirSync(path.join(dataDir, 'conversations')).length
  await page.locator('.chat-row').first().hover()
  await page.locator('.chat-row .menu-trigger').first().click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await page.waitForFunction(() => document.querySelectorAll('.chat-open').length === 1)
  await page.waitForTimeout(800)
  assert.equal(readdirSync(path.join(dataDir, 'conversations')).length, before - 1)
  assert.equal(readdirSync(caches).length, cachesBefore - 1)

  step('built-in diagnostics pass with the model in place')
  const chatsBefore = readdirSync(path.join(dataDir, 'conversations')).length
  const cachesKept = readdirSync(caches).length
  await page.getByRole('button', { name: 'Diagnostics', exact: true }).click()
  await page.getByRole('button', { name: 'Run all checks' }).click()
  await page.getByRole('button', { name: 'Copy report' }).waitFor({ timeout: 300_000 })
  const checks = await page.locator('.checks li').evaluateAll((rows) => rows.map((row) => [row.dataset.check, row.dataset.status, row.querySelector('.detail')?.textContent]))
  for (const [id, status, detail] of checks) console.log(`  ${status.padEnd(5)} ${id}: ${detail}`)
  assert.deepEqual(checks.filter(([, status]) => !['pass', 'warn'].includes(status)), [])
  assert.equal(readdirSync(path.join(dataDir, 'models')).filter((f) => f.endsWith('.part')).length, 0)
  assert.equal(await page.evaluate(() => window.offgrid.call('models:list').then((list) => list.filter((m) => m.state !== 'absent').length)), 1)
  assert.equal(readdirSync(path.join(dataDir, 'conversations')).length, chatsBefore)
  assert.equal(readdirSync(caches).length, cachesKept)
  await shot(page, '09-diagnostics')

  step('deleting a model frees the disk')
  await page.getByRole('button', { name: 'Models', exact: true }).click()
  const last = modelRow(page, 'Qwen3 0.6B')
  await last.getByRole('button', { name: 'Delete' }).click()
  await last.getByRole('button', { name: /Delete 382 MB/ }).click()
  await last.getByRole('button', { name: 'Download' }).waitFor()
  assert.equal(readdirSync(path.join(dataDir, 'models'), { recursive: true }).filter((f) => String(f).endsWith('.gguf')).length, 0)

  step('diagnostics download the model themselves, with pause and resume')
  await page.getByRole('button', { name: 'Diagnostics', exact: true }).click()
  await page.getByRole('button', { name: 'Run again' }).click()
  await page.locator('[data-check=load][data-status=pass]').waitFor({ timeout: 600_000 })
  for (const id of ['pause', 'download']) console.log(`  ${await page.locator(`[data-check=${id}]`).innerText()}`.replace(/\n/g, ' | '))
  assert.equal(await page.locator('[data-check=pause]').getAttribute('data-status'), 'pass')

  step('diagnostics can be stopped and clean up')
  await page.getByRole('button', { name: 'Stop the checks' }).click()
  await page.getByRole('button', { name: 'Copy report' }).waitFor()
  assert.equal(readdirSync(caches).length, cachesKept)

  assert.deepEqual(problems, [])
  console.log('All steps passed.')
} catch (error) {
  if (shots) await page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {})
  if (problems.length) console.error(problems)
  throw error
} finally {
  await app.close().catch(() => {})
  if (!process.env.E2E_DATA_DIR && existsSync(dataDir)) rmSync(dataDir, { recursive: true, force: true })
}
