// The one thing the web preview says when it is asked to do real work. Plain DOM outside React, so the app's
// components stay exactly as they ship.
export const REPO = 'https://github.com/donyaveselov/offgrid'

let dialog: HTMLDialogElement | null = null
let why: HTMLParagraphElement | null = null

function build(): HTMLDialogElement {
  const box = document.createElement('dialog')
  box.className = 'demo-notice'
  box.setAttribute('aria-labelledby', 'demo-notice-title')
  box.innerHTML = `
    <h2 id="demo-notice-title">This is a web preview</h2>
    <p class="demo-why"></p>
    <p>To chat with models, get Offgrid for macOS or Windows from GitHub.</p>
    <div class="row">
      <a class="primary" href="${REPO}" target="_blank" rel="noopener">Get Offgrid on GitHub</a>
      <button class="secondary" type="button" autofocus>Close</button>
    </div>`
  box.querySelector('button')!.addEventListener('click', () => box.close())
  // A click on the backdrop lands on the dialog itself.
  box.addEventListener('click', (event) => { if (event.target === box) box.close() })
  why = box.querySelector('.demo-why')
  document.body.append(box)
  return box
}

/** Shows the notice with a line on why this action needs the desktop app. */
export function showNotice(reason: string): void {
  dialog ??= build()
  why!.textContent = reason
  if (!dialog.open) dialog.showModal()
}
