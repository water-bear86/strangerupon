const form = document.querySelector('#swap')
const input = document.querySelector('#url')
const button = form.querySelector('button')
const statusLine = document.querySelector('#status')
const initialMessage = statusLine.textContent
const dialog = document.querySelector('dialog')
const receipt = document.querySelector('#receipt')
const reportButton = document.querySelector('#report')
const session = new Map()
let pending = null
let busy = false

// Private browsing may disable storage. Keep this tab usable for its lifetime.
function storage(name, value) {
  if (value !== undefined) session.set(name, value)
  try {
    if (value !== undefined) {
      localStorage.setItem(name, value)
      return value
    }
    return localStorage.getItem(name)
  } catch {
    return session.get(name)
  }
}

const visitor = storage('su-visitor') || storage('su-visitor', crypto.randomUUID())
function message(text, error = false) {
  statusLine.textContent = text
  statusLine.classList.toggle('error', error)
}

function setBusy(value) {
  busy = value
  input.readOnly = value
  button.disabled = value
  reportButton.disabled = value
  form.setAttribute('aria-busy', String(value))
}

function showReceipt() {
  receipt.hidden = true
  try {
    const last = JSON.parse(storage('su-last'))
    if (!last || Date.now() - last.time > 86_400_000) return
    document.querySelector('#last').textContent = 'Last swap · ' + last.host
    reportButton.dataset.id = last.id
    receipt.hidden = false
  } catch { /* Discard invalid browser storage. */ }
}

async function post(route, body) {
  const response = await fetch('/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ visitor, ...body }), signal: AbortSignal.timeout(50000)
  })
  if (response.status === 429) throw new Error('Too many tries. Give it a minute and try again.')
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Please try again.')
  return data
}

function showError(error) {
  const messageText = error.constructor === Error ? error.message : 'Couldn’t reach StrangerUpon. Try again.'
  message(messageText, true)
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  const url = input.value.trim()
  if (!url) {
    message('Paste a public website first.', true)
    input.focus()
    return
  }
  if (url !== pending?.url) pending = { url, requestId: crypto.randomUUID() }
  setBusy(true)
  message('Checking your website…')
  try {
    const data = await post('swap', pending)
    const destination = new URL(data.url)
    if (destination.protocol !== 'https:') throw new Error('We couldn’t open that website.')
    storage('su-last', JSON.stringify({ id: pending.requestId, host: destination.hostname, time: Date.now() }))
    pending = null
    input.value = ''
    message('Opening ' + destination.hostname + '…')
    window.location.assign(destination.href)
  } catch (error) {
    setBusy(false)
    showError(error)
    input.focus()
    input.select()
  }
})

reportButton.addEventListener('click', async () => {
  if (busy) return
  setBusy(true)
  try {
    await post('report', { requestId: reportButton.dataset.id })
    storage('su-last', '')
    receipt.hidden = true
    message('Thanks. We’ve blocked that link.')
  } catch (error) {
    showError(error)
  } finally {
    setBusy(false)
  }
})

input.addEventListener('input', () => message(initialMessage))
window.addEventListener('pageshow', () => {
  setBusy(false)
  message(initialMessage)
  showReceipt()
})
document.querySelector('#help').addEventListener('click', () => dialog.showModal())
document.querySelector('#close').addEventListener('click', () => dialog.close())
dialog.addEventListener('click', event => {
  const rect = dialog.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right ||
      event.clientY < rect.top || event.clientY > rect.bottom) dialog.close()
})

// Each row is a five-bit strip of a 5×7 pixel numeral.
const numerals = [
  [14, 17, 19, 21, 25, 17, 14],
  [4, 12, 4, 4, 4, 4, 14],
  [14, 17, 1, 2, 4, 8, 31],
  [30, 1, 1, 14, 1, 1, 30],
  [2, 6, 10, 18, 31, 2, 2],
  [31, 16, 16, 30, 1, 1, 30],
  [14, 16, 16, 30, 17, 17, 14],
  [31, 1, 2, 4, 8, 8, 8],
  [14, 17, 17, 14, 17, 17, 14],
  [14, 17, 17, 15, 1, 1, 14]
]

async function showHits() {
  const counter = document.querySelector('#hits')
  if (!counter) return
  try {
    const response = await fetch('/api/hits', {
      method: 'POST', credentials: 'omit', referrerPolicy: 'strict-origin',
      redirect: 'error', signal: AbortSignal.timeout(8000)
    })
    if (!response.ok) throw new Error()
    const { hits } = await response.json()
    if (typeof hits !== 'string' || !/^[1-9]\d{0,18}$/.test(hits)) throw new Error()

    const digits = hits.padStart(7, '0')
    const canvas = counter.querySelector('canvas')
    canvas.width = digits.length * 8
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#252c20'
    for (let x = 7; x < canvas.width - 1; x += 8) ctx.fillRect(x, 0, 1, canvas.height)
    ctx.fillStyle = '#a4ff51'
    for (let i = 0; i < digits.length; i++) {
      numerals[digits[i]].forEach((row, y) => {
        for (let x = 0; x < 5; x++) {
          if (row & (16 >> x)) ctx.fillRect(i * 8 + x + 1, y + 1, 1, 1)
        }
      })
    }
    canvas.textContent = digits
    counter.setAttribute('aria-label', hits + (hits === '1' ? ' homepage hit' : ' homepage hits'))
  } catch {
    // Never interrupt a swap or invent a total if the counter is unavailable.
    counter.hidden = true
  }
}

// Run once per document, including reloads, but skip cached Back restores.
if (document.prerendering) document.addEventListener('prerenderingchange', showHits, { once: true })
else showHits()
