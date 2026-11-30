// Records docs/demo.gif from the real packaged app with a real model. Needs ffmpeg.
// Usage: node scripts/demo.mjs <path to the packaged executable> [output.gif]
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { _electron } from 'playwright-core'

const [executable, output = 'docs/demo.gif'] = process.argv.slice(2)
if (!executable) throw new Error('Usage: node scripts/demo.mjs <packaged executable> [output.gif]')
const work = mkdtempSync(path.join(os.tmpdir(), 'offgrid-demo-'))
const app = await _electron.launch({
  executablePath: path.resolve(executable),
  env: { ...process.env, OFFGRID_DATA_DIR: path.join(work, 'data'), OFFGRID_DEV_MODE: '1' },
  colorScheme: null
})

try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(60_000)
  await page.evaluate(() => window.offgrid.call('settings:set', { theme: 'light', temperature: 0 }))
  await page.reload()
  await page.getByRole('heading', { name: 'A chat that never leaves this device' }).waitFor()
  // Cold registry lookups are slow once per machine, so do them before filming.
  await page.evaluate(async () => { for (const m of await window.offgrid.call('models:list')) await window.offgrid.call('models:fit', m.id, 8192) })

  // A pointer and captions, because a page capture has neither.
  await page.evaluate(() => {
    const add = (css, text = '') => {
      const el = document.createElement('div')
      el.style.cssText = `position:fixed;z-index:99;pointer-events:none;${css}`
      el.innerHTML = text
      return document.body.appendChild(el)
    }
    const pointer = add('left:0;top:0;transform:translate(700px,500px)', '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M4 2l15 12-7 1-4 7z" fill="#111" stroke="#fff" stroke-width="1.6"/></svg>')
    window.addEventListener('mousemove', (e) => { pointer.style.transform = `translate(${e.clientX - 4}px,${e.clientY - 2}px)` }, true)
    const caption = add('left:50%;bottom:14px;translate:calc(-50% + 128px);padding:7px 16px;border-radius:99px;background:#111827;color:#fff;font:600 15px Instrument Sans Variable,sans-serif;opacity:0')
    window.demoCaption = (text) => { caption.textContent = text; caption.style.opacity = text ? 1 : 0 }
  })

  let at = { x: 700, y: 500 }
  const move = async (locator) => {
    const box = await locator.boundingBox()
    const to = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    for (let i = 1; i <= 14; i++) {
      const t = i / 14, ease = t * t * (3 - 2 * t)
      await page.mouse.move(at.x + (to.x - at.x) * ease, at.y + (to.y - at.y) * ease)
      await page.waitForTimeout(18)
    }
    at = to
  }
  const click = async (locator) => {
    await locator.waitFor()
    await move(locator)
    await page.waitForTimeout(120)
    await page.mouse.click(at.x, at.y)
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const hold = (ms) => page.waitForTimeout(ms)
  const caption = (text) => page.evaluate((t) => window.demoCaption(t), text)
  const type = async (text) => {
    await click(page.getByRole('textbox', { name: 'Message', exact: true }))
    await page.keyboard.type(text, { delay: 16 })
    await hold(250)
    await page.keyboard.press('Enter')
  }
  const answered = (n) => page.waitForFunction((count) => document.querySelectorAll('.message.assistant footer').length === count && !document.querySelector('[aria-busy=true]'), n)

  const frames = []
  const speeds = [{ from: 0, speed: 1 }]
  const speed = (value) => speeds.push({ from: Date.now() / 1000, speed: value })
  const cdp = await page.context().newCDPSession(page)
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const file = path.join(work, `f${String(frames.length).padStart(5, '0')}.jpg`)
    writeFileSync(file, Buffer.from(data, 'base64'))
    frames.push({ file, time: metadata.timestamp })
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: 2360, maxHeight: 1560 })

  await caption('Private AI chat, on your own computer')
  await hold(1500)
  await caption('Memory use is checked before you download')
  await click(button('Models'))
  await page.locator('.specs [data-tone=good]').nth(2).waitFor()
  await hold(1200)
  const row = page.locator('.model').filter({ has: page.getByRole('heading', { name: 'Qwen3 0.6B' }) })
  await caption('Downloads pause and resume, sped up 3×')
  await click(row.getByRole('button', { name: 'Download' }))
  speed(3)
  await page.waitForFunction(() => Number(document.querySelector('[role=progressbar]')?.getAttribute('aria-valuenow')) >= 18)
  speed(1)
  await caption('Downloads pause and resume')
  await click(row.getByRole('button', { name: 'Pause' }))
  await row.getByText(/paused/).waitFor()
  await hold(900)
  await click(row.getByRole('button', { name: 'Resume' }))
  await hold(400)
  await caption('Downloading, sped up 10×')
  speed(10)
  await page.locator('.engine-line').getByText('on this device').waitFor({ timeout: 600_000 })
  speed(1)
  await caption('Answers stream from the local model')
  await click(button('New chat'))
  await type('Write a short Python function that checks if a word is a palindrome.')
  await answered(1)
  await page.locator('.code').first().waitFor()
  await hold(1800)
  await caption('Attach a text file and ask about it')
  await page.locator('input[type=file]').setInputFiles({ name: 'meeting.txt', mimeType: 'text/plain', buffer: Buffer.from('Meeting notes. The release date is 14 March. Maya owns the installer. Leo owns the tests.') })
  await type('When is the release?')
  await answered(2)
  await hold(1600)
  await caption('Stop at any time')
  await type('Write a long story about a lighthouse keeper, at least 1500 words.')
  await page.waitForFunction(() => (document.querySelector('[aria-busy=true] .markdown')?.textContent.length ?? 0) > 200)
  await click(button('Stop'))
  await answered(3)
  await hold(1000)
  await caption('Light and dark')
  await click(button('Settings'))
  await move(page.getByLabel('Theme'))
  await page.getByLabel('Theme').selectOption('dark')
  await hold(1000)
  await caption('Built-in diagnostics, sped up 3×')
  await click(button('Diagnostics'))
  await click(button('Run all checks'))
  speed(3)
  await button('Copy report').waitFor({ timeout: 300_000 })
  speed(1)
  await caption('')
  // A screencast can miss the last change before the page goes still, so add that frame by hand.
  await hold(400)
  const file = path.join(work, 'last.jpg')
  await page.screenshot({ path: file, type: 'jpeg', quality: 95 })
  frames.push({ file, time: Date.now() / 1000 })
  await hold(3000)
  await cdp.send('Page.stopScreencast')
  const end = Date.now() / 1000
  // Frames that arrived after the still one show nothing newer.
  frames.splice(frames.findIndex((f) => f.file.endsWith('last.jpg')) + 1)

  // Screencast frames arrive only when something changes, so each one is shown until the next.
  const played = (from, to) => speeds.reduce((sum, { from: start, speed: rate }, i) => {
    const overlap = Math.min(to, speeds[i + 1]?.from ?? Infinity) - Math.max(from, start)
    return overlap > 0 ? sum + overlap / rate : sum
  }, 0)
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.001, played(f.time, frames[i + 1]?.time ?? end)).toFixed(4)}`)
  // ffmpeg ignores the duration of the last entry, so it is listed twice and the output is cut to length.
  writeFileSync(path.join(work, 'list.txt'), `${list.join('\n')}\nfile '${frames.at(-1).file}'\n`)
  execFileSync('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(work, 'list.txt'), '-filter_complex',
    '[0:v]fps=15,scale=960:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
    '-t', played(frames[0].time, end).toFixed(2), '-loop', '0', output
  ], { stdio: 'inherit' })
  console.log(`${output}: ${frames.length} frames, ${played(frames[0].time, end).toFixed(1)} s, ${(statSync(output).size / 1e6).toFixed(1)} MB`)
} finally {
  await app.close().catch(() => {})
  rmSync(work, { recursive: true, force: true })
}
