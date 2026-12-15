const form = document.querySelector('#swap')
const input = document.querySelector('#url')
const button = form.querySelector('button')
const statusLine = document.querySelector('#status')
const initialMessage = statusLine.textContent
const dialog = document.querySelector('dialog')
const receipt = document.querySelector('#receipt')
const votes = receipt.querySelectorAll('.vote')
const score = document.querySelector('#score')
const reportButton = document.querySelector('#report')
const next = document.querySelector('#next')
const elsewhere = document.querySelector('#elsewhere')
const another = document.querySelector('#another')
const session = new Map()
let pending = null
let busy = false
let last = null
let expiryTimer

// Private browsing may disable storage. Keep this tab usable for its lifetime.
function storage(name, value) {
  if (value !== undefined) session.set(name, value)
  try {
    const store = name === 'su-pending' ? sessionStorage : localStorage
    if (value !== undefined) {
      store.setItem(name, value)
      return value
    }
    return store.getItem(name)
  } catch {
    return session.get(name)
  }
}

const visitor = storage('su-visitor') || storage('su-visitor', crypto.randomUUID())
// Attribute only this landing page. Never extract a click ID from a submitted link.
const twclid = new URLSearchParams(window.location.search).get('twclid')

function message(text, error = false) {
  statusLine.textContent = text
  statusLine.classList.toggle('error', error)
}

function setBusy(value, swapping = false) {
  busy = value
  input.readOnly = value
  button.disabled = value
  reportButton.disabled = value
  elsewhere.disabled = value
  another.disabled = value
  for (const vote of votes) vote.disabled = value
  form.setAttribute('aria-busy', String(value && swapping))
}

function readReceipt() {
  try {
    const saved = JSON.parse(storage('su-last'))
    if (typeof saved?.id === 'string' && typeof saved.host === 'string' &&
        Number.isFinite(saved.time) && saved.time + 86_400_000 > Date.now()) return saved
  } catch { /* Discard invalid browser storage. */ }
  return null
}

function showReceipt() {
  clearTimeout(expiryTimer)
  last = readReceipt()
  const voted = last?.vote === 1 || last?.vote === -1
  receipt.hidden = !last
  receipt.classList.toggle('voted', voted)
  next.hidden = !voted
  form.hidden = !!last && (!voted || !input.value.trim())
  another.hidden = !form.hidden
  message(last ? '' : initialMessage)
  offerRecovery()
  if (!last) return

  document.querySelector('#last').textContent = last.host
  for (const vote of votes) vote.setAttribute('aria-pressed', String(last.vote === Number(vote.value)))
  score.hidden = !voted
  const points = voted && Number(last.score) > 0 ? '+' + last.score : last.score
  score.textContent = voted ? points : ''
  score.title = voted ? 'Site score ' + points + '. Select the other thumb to change your vote.' : ''
  expiryTimer = setTimeout(showReceipt, last.time + 86_400_000 - Date.now())
}

function saveReceipt(value) {
  storage('su-last', value ? JSON.stringify(value) : '')
  showReceipt()
}

async function post(route, body) {
  const response = await fetch('/api/' + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, referrerPolicy: 'strict-origin',
    body: JSON.stringify({ visitor, ...body }), signal: AbortSignal.timeout(50000)
  })
  const data = response.status === 429
    ? { error: 'Too many tries. Give it a minute and try again.' }
    : await response.json()
  if (!response.ok) {
    const error = new Error(data.error || 'Please try again.')
    error.status = response.status
    error.receipt = data.receipt
    throw error
  }
  return data
}

function showError(error) {
  const messageText = error.constructor === Error ? error.message : 'Couldn’t reach StrangerUpon. Try again.'
  message(messageText, true)
}

// Keep only a request ID across reloads. A retry never needs to save the
// submitted URL or automatically navigate away on page load.
function clearPending(id) {
  if (storage('su-pending') === id) storage('su-pending', '')
}

function offerRecovery() {
  const id = storage('su-pending')
  if (!id) return
  const open = document.createElement('button')
  open.type = 'button'
  open.textContent = 'Recover my swap'
  open.style.textDecoration = 'underline'
  open.addEventListener('click', () => {
    if (!busy) sendSwap({ requestId: id, url: null })
  })
  statusLine.replaceChildren('Missed your swap? ', open)
}

function restorePending(error) {
  if (error.status !== 409 || !error.receipt) return false
  storage('su-pending', error.receipt.id)
  saveReceipt(error.receipt)
  statusLine.querySelector('button')?.focus()
  return true
}

function openSite(id, data) {
  const destination = new URL(data.url)
  if (destination.protocol !== 'https:') throw new Error('We couldn’t open that website.')
  storage('su-last', JSON.stringify({ id, host: destination.hostname, time: data.time ?? Date.now() }))
  clearPending(id)
  pending = null
  input.value = ''
  message('Opening ' + destination.hostname + '… Use Back to vote.')
  window.location.assign(destination.href)
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy || (last && !last.vote)) return
  const url = input.value.trim()
  if (!url) {
    message('Paste a public website first.', true)
    input.focus()
    return
  }
  if (url !== pending?.url) {
    pending = { url, requestId: crypto.randomUUID() }
    if (twclid && /^[a-zA-Z0-9_-]{1,512}$/.test(twclid)) pending.twclid = twclid
  }
  storage('su-pending', pending.requestId)
  await sendSwap(pending)
})

async function sendSwap(request) {
  setBusy(true, true)
  message(request.url === null ? 'Looking for your swap…' : 'Checking your website… Use Back to vote and keep exploring.')
  try {
    const data = await post('swap', request)
    openSite(request.requestId, data)
  } catch (error) {
    setBusy(false)
    if (restorePending(error)) return
    showError(error)
    if (!error.status) offerRecovery()
    else if (request.url !== null || error.status === 404) clearPending(request.requestId)
    if (request.url !== null) {
      input.focus()
      input.select()
    }
  }
}

another.addEventListener('click', () => {
  another.hidden = true
  form.hidden = false
  input.focus()
})

elsewhere.addEventListener('click', async () => {
  if (busy || !last?.vote) return
  // The voted receipt is also the retry key. Never submit a new swap for a pick.
  const parentId = last.id
  setBusy(true)
  message('Checking another stranger’s pick… Use Back to vote again.')
  try {
    const data = await post('elsewhere', { requestId: parentId })
    if (readReceipt()?.id !== parentId) {
      setBusy(false)
      return showReceipt()
    }
    if (data.empty) {
      setBusy(false)
      next.hidden = true
      form.hidden = false
      message('You’ve seen all the current picks.')
      return
    }
    if (typeof data.id !== 'string' || !data.id || !Number.isFinite(data.time)) {
      throw new Error('We couldn’t open that website.')
    }
    openSite(data.id, data)
  } catch (error) {
    setBusy(false)
    if (readReceipt()?.id !== parentId) return showReceipt()
    if (restorePending(error)) return
    if (error.status === 404 || error.status === 409) {
      next.hidden = true
      form.hidden = false
    }
    showError(error)
  }
})

async function rateSite(vote) {
  if (busy || !last || (vote && vote === last.vote)) return
  const current = last
  setBusy(true)
  message(vote ? 'Saving your vote…' : 'Sending report…')
  try {
    const result = await post(vote ? 'vote' : 'report', { requestId: current.id, vote })
    clearPending(current.id)
    // A different tab may have already received another site.
    if (readReceipt()?.id !== current.id) return showReceipt()
    if (vote) {
      saveReceipt({ ...current, host: result.host, vote: result.vote, score: result.score })
    } else {
      saveReceipt(null)
      message('Thanks. We’ve blocked that link.')
    }
  } catch (error) {
    if (error.status === 404 && readReceipt()?.id === current.id) {
      clearPending(current.id)
      saveReceipt(null)
    }
    showError(error)
  } finally {
    setBusy(false)
  }
  if (vote && !current.vote && current.id === last?.id && last.vote) elsewhere.focus()
}

for (const vote of votes) vote.addEventListener('click', () => rateSite(Number(vote.value)))
reportButton.addEventListener('click', () => rateSite())

input.addEventListener('input', () => message(last ? '' : initialMessage))
window.addEventListener('pageshow', () => {
  setBusy(false)
  showReceipt()
})
window.addEventListener('storage', event => {
  if (event.key === 'su-last') showReceipt()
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

    // The retro ticker has a starting value. The API only counts real page loads.
    const start = BigInt(counter.dataset.start)
    const total = start + BigInt(hits)
    const digits = total.toString().padStart(7, '0')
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
    counter.title = `Started at ${start.toLocaleString('en-US')}. ${hits} homepage ${hits === '1' ? 'hit' : 'hits'} recorded.`
    counter.setAttribute('aria-label', `Ticker ${total.toLocaleString('en-US')}. ${counter.title}`)
  } catch {
    // Never interrupt a swap or invent a total if the counter is unavailable.
    counter.hidden = true
  }
}

// Run once per document, including reloads, but skip cached Back restores.
if (document.prerendering) document.addEventListener('prerenderingchange', showHits, { once: true })
else showHits()
