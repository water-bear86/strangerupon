const navigation = window.strangerNavigation
const form = document.querySelector('#swap')
const input = document.querySelector('#url')
const button = form.querySelector('button')
const statusLine = document.querySelector('#status')
const initialMessage = statusLine.textContent
const receipt = document.querySelector('#receipt')
const votes = receipt.querySelectorAll('.vote')
const score = document.querySelector('#score')
const reportButton = document.querySelector('#report')
const next = document.querySelector('#next')
const elsewhere = document.querySelector('#elsewhere')
const another = document.querySelector('#another')
const handoff = document.querySelector('#handoff-dialog')
const handoffHost = document.querySelector('#handoff-host')
const handoffOpen = document.querySelector('#handoff-open')
const handoffView = document.querySelector('#handoff-view')
const handoffClose = document.querySelector('#handoff-close')
const session = new Map()
let pending = null
let busy = false
let last = null
let handoffId = null
let expiryTimer
const homeTitle = document.title
const companion = window.createCompanion?.({
  vote(direction, id, fromPanel) {
    if (last?.id !== id) return showReceipt()
    return rateSite(direction, fromPanel === true)
  },
  explore: takeElsewhere,
  accept: acceptHandoff,
  stay: () => handoff.close(),
  report: () => { window.focus(); reportButton.click() },
  notify: (text, error = true) => message(text, error)
})

function syncCompanion() {
  companion?.sync({
    receipt: last,
    busy,
    canExplore: !next.hidden,
    notice: statusLine.classList.contains('error') || (last?.vote && next.hidden) ? statusLine.textContent : '',
    openLink: handoff.open && handoffId === last?.id ? handoffOpen.href : null
  })
}

// Private browsing may disable storage. Keep this tab usable for its lifetime.
function storage(name, value) {
  if (value !== undefined) session.set(name, value)
  try {
    const store = (name === 'su-pending' || name === 'su-return-reward') ? sessionStorage : localStorage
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
  syncCompanion()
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
  syncCompanion()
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
  if (handoff.open && (last?.id !== handoffId || voted)) handoff.close()
  document.title = last && !voted ? 'Vote on ' + last.host + ' | StrangerLinks' : homeTitle
  receipt.hidden = !last
  receipt.classList.toggle('voted', voted)
  next.hidden = !voted
  form.hidden = !!last && (!voted || !input.value.trim())
  another.hidden = !form.hidden
  message(last ? '' : companion?.welcome || initialMessage)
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
  const response = await navigation.post(route, { visitor, ...body }, 50000)
  const data = response.status === 429
    ? { error: 'Too many tries. Give it a minute and try again.' }
    : await response.json()
  if (!response.ok) {
    const error = new Error(data.error || 'Please try again.')
    error.status = response.status
    error.receipt = data.receipt
    error.reward = data.reward
    throw error
  }
  return data
}

function showError(error) {
  const messageText = error.constructor === Error ? error.message : 'Couldn’t reach StrangerLinks. Try again.'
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
    if (!busy) sendSwap({ requestId: id, url: null }, navigation.reserve())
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

async function openSite(id, data, tab) {
  const destination = new URL(data.url)
  if (destination.protocol !== 'https:' || destination.username || destination.password ||
      destination.origin === window.location.origin || destination.origin === 'https://strangerlinks.online') throw new Error('We couldn’t open that website.')
  // Commit the receipt before handing off to the browser. Keep recovery if handoff fails.
  storage('su-pending', id)
  pending = null
  input.value = ''
  setBusy(false)
  saveReceipt({ id, host: destination.hostname, time: data.time ?? Date.now() })
  let durable = false
  try { durable = JSON.parse(localStorage.getItem('su-last'))?.id === id }
  catch { /* Same-tab navigation requires durable storage. */ }
  if (data.reward) storage('su-return-reward', JSON.stringify({ id, reward: data.reward }))
  let opened = false
  try { opened = await navigation.open(destination, tab, durable) }
  catch { /* An unavailable native browser should still offer the explicit fallback. */ }
  if (opened) {
    clearPending(id)
    if (navigation.native || tab) {
      if (data.reward) window.firstFind?.show(data.reward)
      storage('su-return-reward', '')
    }
    return true
  }
  handoffHost.textContent = destination.hostname
  handoffOpen.href = destination.href
  handoffId = id
  handoffView.hidden = true
  handoff.showModal()
  syncCompanion()
  storage('su-return-reward', '')
  if (data.reward) window.firstFind?.show(data.reward, handoff)
  return false
}

handoffOpen.addEventListener('click', acceptHandoff)
handoffView.addEventListener('click', acceptHandoff)
function acceptHandoff(event) {
  const saved = readReceipt()
  const embedded = event.currentTarget === handoffView
  if (!handoff.open || !handoffId || busy || saved?.id !== handoffId || saved.vote ||
      storage('su-pending') !== handoffId || (!embedded && event.currentTarget.href !== handoffOpen.href)) {
    event.preventDefault()
    handoff.close()
    return showReceipt()
  }
  // Only the visitor's explicit viewer choice may create an iframe. Both
  // external actions are ordinary isolated links, including the PiP copy.
  if (embedded && (handoffView.hidden || !companion?.showPick?.(new URL(handoffOpen.href)))) {
    handoffView.hidden = true
    handoffOpen.focus()
    return
  }
  handoff.close()
  if (handoffId) clearPending(handoffId)
  handoffId = null
  showReceipt()
}
handoffClose.addEventListener('click', () => handoff.close())
handoff.addEventListener('close', () => {
  if (handoff.open) return
  handoffId = null
  handoffOpen.removeAttribute('href')
  handoffHost.textContent = ''
  window.firstFind?.returnHome()
  syncCompanion()
})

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
  await sendSwap(pending, navigation.reserve())
})

async function sendSwap(request, tab) {
  if (request.url !== null) window.firstFind?.clear()
  setBusy(true, true)
  message(request.url === null ? 'Looking for your swap…' : 'Checking your website…')
  try {
    const data = await post('swap', request)
    await openSite(request.requestId, data, tab)
  } catch (error) {
    tab?.close()
    setBusy(false)
    if (restorePending(error)) return
    showError(error)
    if (error.reward) window.firstFind?.show(error.reward)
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

elsewhere.addEventListener('click', () => takeElsewhere(last?.id))

async function takeElsewhere(parentId, owner) {
  if (busy || next.hidden || !last?.vote) return
  const saved = readReceipt()
  if (last.id !== parentId || saved?.id !== parentId || !saved.vote) return showReceipt()
  // The voted receipt is also the retry key. Never submit a new swap for a pick.
  const tab = navigation.reserve(owner)
  setBusy(true)
  message('Checking another stranger’s pick…')
  try {
    const data = await post('elsewhere', { requestId: parentId })
    if (readReceipt()?.id !== parentId) {
      tab?.close()
      setBusy(false)
      return showReceipt()
    }
    if (data.empty) {
      tab?.close()
      setBusy(false)
      next.hidden = true
      form.hidden = false
      message('You’ve seen all the current picks.')
      return
    }
    if (typeof data.id !== 'string' || !data.id || !Number.isFinite(data.time)) {
      throw new Error('We couldn’t open that website.')
    }
    await openSite(data.id, data, tab)
  } catch (error) {
    tab?.close()
    setBusy(false)
    if (readReceipt()?.id !== parentId) return showReceipt()
    if (restorePending(error)) return
    if (error.status === 404 || error.status === 409) {
      next.hidden = true
      form.hidden = false
    }
    showError(error)
  }
}

async function rateSite(vote, fromPage = true) {
  if (busy || !last) return
  const saved = readReceipt()
  if (saved?.id !== last.id || saved.vote !== last.vote) return showReceipt()
  if (fromPage) companion?.pinControls?.()
  if (vote === last.vote) return
  const current = last
  setBusy(true)
  message('Saving your vote…')
  try {
    const result = await post('vote', { requestId: current.id, vote })
    clearPending(current.id)
    // A different tab may have already received another site.
    if (readReceipt()?.id !== current.id) return showReceipt()
    saveReceipt({ ...current, host: result.host, vote: result.vote, score: result.score })
  } catch (error) {
    if (error.status === 404 && readReceipt()?.id === current.id) {
      clearPending(current.id)
      saveReceipt(null)
    }
    showError(error)
  } finally {
    setBusy(false)
  }
  if (fromPage && !current.vote && current.id === last?.id && last.vote) elsewhere.focus()
}

for (const vote of votes) vote.addEventListener('click', () => rateSite(Number(vote.value)))

input.addEventListener('input', () => message(last ? '' : initialMessage))
window.addEventListener('pageshow', () => {
  setBusy(false)
  showReceipt()
  try {
    const item = JSON.parse(storage('su-return-reward') || 'null')
    if (item && item.id === last?.id) {
      storage('su-return-reward', '')
      window.firstFind?.show(item.reward)
    }
  } catch { /* Ignore invalid visitor storage. */ }
})
window.addEventListener('storage', event => {
  if (event.key === 'su-last') showReceipt()
})

// Check once on opening a report. Network errors must never prevent reporting.
let optionsRequested = false
async function checkFollowUp() {
  if (optionsRequested) return
  optionsRequested = true
  try {
    const response = await navigation.post('tickets', { action: 'options' }, 4000)
    if (!response.ok) throw new Error()
    if ((await response.json()).discord !== true) return
    for (const option of document.querySelectorAll('.follow-up')) {
      option.querySelector('input').disabled = false
      option.hidden = false
    }
  } catch {
    optionsRequested = false
  }
}
for (const trigger of document.querySelectorAll('header button[aria-controls], #report[aria-controls]')) {
  const dialog = document.getElementById(trigger.getAttribute('aria-controls'))
  trigger.addEventListener('click', () => {
    dialog.showModal()
    if (dialog.id === 'site-dialog' || dialog.id === 'problem-dialog') checkFollowUp()
  })
}
for (const dialog of document.querySelectorAll('dialog:not(#handoff-dialog)')) {
  dialog.querySelector('.close').addEventListener('click', () => dialog.close())
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return
    const rect = dialog.getBoundingClientRect()
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close()
  })
}

const ticketDialog = document.querySelector('#ticket-dialog')
const ticketNumber = document.querySelector('#ticket-number')
const ticketStatus = document.querySelector('#ticket-status')

function offerClaim(result) {
  if (!result.number) return
  ticketNumber.textContent = result.number
  ticketStatus.textContent = ''
  ticketDialog.showModal()
}
ticketDialog.addEventListener('close', () => { ticketNumber.textContent = '' })
document.querySelector('#copy-ticket').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(ticketNumber.textContent)
    ticketStatus.textContent = 'Copied. Keep this number private.'
  } catch {
    ticketNumber.focus()
    window.getSelection().selectAllChildren(ticketNumber)
    ticketStatus.textContent = 'Number selected. Use your device’s Copy command.'
  }
})

const siteForm = document.querySelector('#site-form')
const siteDialog = document.querySelector('#site-dialog')
const siteStatus = document.querySelector('#site-status')
let reportingId
reportButton.addEventListener('click', () => {
  reportingId = last?.id
  siteForm.reset()
  siteStatus.textContent = ''
})
siteForm.addEventListener('submit', async event => {
  event.preventDefault()
  if (busy) return
  const requestId = reportingId
  if (!requestId || readReceipt()?.id !== requestId) {
    siteDialog.close()
    showReceipt()
    return message('Your swap changed. Check the current site before reporting.', true)
  }
  setBusy(true)
  siteStatus.textContent = 'Sending…'
  try {
    const followUp = siteForm.elements.followUp.checked
    const result = await post('report', { requestId, category: siteForm.elements.category.value, followUp })
    if (!result.reported) throw new Error('Couldn’t confirm your report. Try again.')
    clearPending(requestId)
    if (readReceipt()?.id === requestId) saveReceipt(null)
    else showReceipt()
    siteDialog.close()
    message('Thanks. We’ve blocked that link.' + (followUp && !result.number ? ' No new Discord number was issued.' : ''))
    offerClaim(result)
  } catch (error) {
    if (error.status === 404) {
      siteDialog.close()
      clearPending(requestId)
      if (readReceipt()?.id === requestId) saveReceipt(null)
    }
    if (siteDialog.open) siteStatus.textContent = error.status ? error.message : 'Couldn’t send your report. Try again.'
    else showError(error)
  } finally {
    setBusy(false)
  }
})

window.addEventListener('DOMContentLoaded', () => {
  const help = document.querySelector('#help-dialog')
  const heading = help.querySelector('#about')
  const guide = help.querySelector('.guide')
  const player = help.querySelector('#walkthrough')
  const video = player.querySelector('video')
  const back = player.querySelector('#all-videos')
  const failure = player.querySelector('#video-error')
  const title = heading.textContent
  let selected

  function reset() {
    video.pause()
    video.removeAttribute('src')
    video.load()
    player.hidden = true
    guide.hidden = false
    heading.textContent = title
  }

  for (const clip of guide.querySelectorAll('[data-clip]')) {
    clip.addEventListener('click', () => {
      selected = clip
      guide.hidden = true
      player.hidden = false
      failure.hidden = true
      heading.textContent = clip.textContent
      player.querySelector('#steps').textContent = clip.dataset.steps
      video.setAttribute('aria-label', clip.textContent)
      video.src = '/how-to/' + clip.dataset.clip + '.mp4'
      video.play().catch(() => { /* Native controls remain available. */ })
      help.scrollTop = 0
      back.focus()
    })
  }
  video.addEventListener('error', () => { failure.hidden = false })
  back.addEventListener('click', () => {
    reset()
    selected.focus()
  })
  help.addEventListener('close', () => {
    if (selected) reset()
    if (location.hash === '#how-to') history.replaceState(null, '', location.pathname + location.search)
  })
  function openGuide() {
    if (location.hash === '#how-to' && !help.open) help.showModal()
  }
  window.addEventListener('hashchange', openGuide)
  openGuide()
})

const problemForm = document.querySelector('#problem-form')
const problemMessage = document.querySelector('#problem-message')
const problemStatus = document.querySelector('#problem-status')
const sendReport = problemForm.querySelector('button')
let draft

problemMessage.addEventListener('input', () => { problemStatus.textContent = '' })
problemForm.addEventListener('submit', async event => {
  event.preventDefault()
  if (sendReport.disabled) return
  const description = problemMessage.value.trim()
  if (!description || description.length > problemMessage.maxLength) {
    problemStatus.textContent = 'Please describe the problem in up to 1,500 characters.'
    problemMessage.focus()
    return
  }
  sendReport.disabled = true
  problemMessage.readOnly = true
  problemStatus.textContent = 'Sending…'
  try {
    // General feedback never includes a visitor ID, swap details or an ad click ID.
    const fields = problemForm.elements
    const followUp = fields.followUp.checked
    const category = fields.category.value
    if (draft?.message !== description || draft.category !== category || draft.followUp !== followUp) {
      draft = { action: 'create', requestId: crypto.randomUUID(), message: description, category, followUp }
    }
    const response = await navigation.post('tickets', { ...draft, 'bot-field': fields['bot-field'].value }, 15000)
    if (!response.ok) throw new Error()
    const result = await response.json()
    if (!result.reported) throw new Error()
    draft = null
    problemForm.reset()
    problemStatus.textContent = followUp && !result.number
      ? 'Your report was sent. No new Discord number was issued.'
      : 'Thanks for letting us know. Your report was sent.'
    if (result.number) {
      document.querySelector('#problem-dialog').close()
      offerClaim(result)
    }
  } catch {
    problemStatus.textContent = 'We couldn’t send your report. Please try again.'
  } finally {
    sendReport.disabled = false
    problemMessage.readOnly = false
  }
})
