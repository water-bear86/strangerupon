// Keep visitor and voting data on StrangerLinks. Never pass it to a destination.
window.createCompanion = function ({ vote, explore, notify, accept, stay, report }) {
  const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches
  const desktop = !window.strangerNavigation?.native && matchMedia('(hover: hover) and (pointer: fine)').matches && !navigator.standalone
  const pin = document.querySelector('#pin')
  const field = document.querySelector('#url')
  const pinKey = 'su-pin-votes'
  const tip = document.querySelector('#return-tip')
  const pip = window.documentPictureInPicture
  let panel
  let remote
  let opening = false
  let popupReported = false
  let state = {}
  let viewer

  if (!window.strangerNavigation?.native && 'serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Private browsing may disable workers. Online swaps still work.
    })
  }

  if (desktop) {
    tip.textContent = 'Swap opens a site submitted by another person. Close its tab to return and vote.'
    if (pip?.requestWindow) {
      tip.textContent = 'Select the URL field to pin the controls. Swap opens the pick in a new tab; vote or report from the floating controls.'
      try { pin.checked = localStorage.getItem(pinKey) !== 'off' }
      catch { pin.checked = true }
      document.querySelector('#pin-option').hidden = false
      field.addEventListener('focus', pinControls)
      field.addEventListener('click', pinControls)
      pin.addEventListener('change', () => {
        try { localStorage.setItem(pinKey, pin.checked ? 'on' : 'off') }
        catch { /* The checkbox still works for this page without storage. */ }
        if (pin.checked) openRemote()
        else remote?.win.close()
      })
      window.addEventListener('storage', event => {
        if (event.key !== pinKey) return
        pin.checked = event.newValue !== 'off'
        if (!pin.checked) remote?.win.close()
      })
    }
  } else {
    const native = window.strangerNavigation?.native
    if (!native && !standalone) offerInstall()
    tip.textContent = native ? 'Tap Done to return and vote or report.' : 'Go back to StrangerLinks to vote or report.'

  }

  if (desktop && location.hash === '#vote-controls') {
    const root = document.createElement('section')
    root.className = 'remote'
    document.body.classList.add('compact')
    document.body.append(root)
    panel = buildControls(window, root)
  }

  function returnHome() {
    if (panel) {
      panel.root.remove()
      panel = null
      document.body.classList.remove('compact')
      history.replaceState(null, '', '/')
      if (window.innerWidth < 600) {
        window.resizeTo(Math.min(1024, screen.availWidth), Math.min(820, screen.availHeight))
      }
      document.querySelector('#help').focus()
    }
    window.focus()
  }

  function offerInstall() {
    const install = document.querySelector('#install')
    const dialog = document.querySelector('#install-dialog')
    const apple = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
    if (apple) {
      document.querySelector('#install-steps').textContent =
        'In Safari, tap Share, then Add to Home Screen. Turn on Open as Web App if offered, then tap Add.'
    }
    let prompt
    install.hidden = !(apple || /Android/.test(navigator.userAgent))
    window.addEventListener('beforeinstallprompt', event => {
      event.preventDefault()
      prompt = event
      install.hidden = false
    })
    window.addEventListener('appinstalled', () => {
      install.hidden = true
      dialog.close()
    })
    install.addEventListener('click', async () => {
      if (prompt) {
        const event = prompt
        prompt = null
        try {
          await event.prompt()
          return
        } catch { /* Fall through to manual instructions. */ }
      }
      dialog.showModal()
    })
  }

  function mobileViewer(dialog) {
    const toggle = document.querySelector('#viewer-enabled')
    const key = 'su-mobile-viewer'
    const host = dialog.querySelector('#viewer-host')
    const open = dialog.querySelector('#viewer-open')
    const report = dialog.querySelector('#viewer-report')
    const go = dialog.querySelector('#viewer-next')
    const status = dialog.querySelector('#viewer-status')
    const content = dialog.querySelector('#viewer-content')
    const votes = dialog.querySelectorAll('.vote')
    let currentId

    document.querySelector('#viewer-option').hidden = false
    try { toggle.checked = localStorage.getItem(key) !== 'off' }
    catch { toggle.checked = true }
    toggle.addEventListener('change', () => {
      try { localStorage.setItem(key, toggle.checked ? 'on' : 'off') }
      catch { /* The preference still works for this page. */ }
      if (!state.receipt && !state.busy) notify(toggle.checked
        ? 'Vote in the top bar as you explore.' : 'Return to StrangerLinks to vote.', false)
    })

    function active() {
      return dialog.open && !state.busy && currentId && currentId === state.receipt?.id
    }
    for (const button of votes) {
      button.addEventListener('click', () => {
        if (active()) vote(Number(button.value), currentId, false)
      })
    }
    go.addEventListener('click', () => {
      if (active() && canExplore()) explore(currentId)
    })
    report.addEventListener('click', () => {
      if (!active()) return
      dialog.close()
      document.querySelector('#report').click()
    })
    function clear() {
      currentId = null
      content.replaceChildren()
      open.removeAttribute('href')
      host.textContent = status.textContent = ''
    }
    dialog.addEventListener('close', () => {
      // A new pick may already have opened in this dialog.
      if (!dialog.open) clear()
    })

    function update() {
      if (!dialog.open) return
      if (currentId !== state.receipt?.id) {
        dialog.close()
        clear()
        return
      }
      for (const button of votes) {
        button.disabled = state.busy
        button.setAttribute('aria-pressed', String(state.receipt.vote === Number(button.value)))
      }
      report.disabled = go.disabled = state.busy
      go.hidden = !canExplore()
      status.textContent = state.busy ? 'One moment…' : state.notice || ''
    }

    function show(destination) {
      if (!toggle.checked || !state.receipt || destination.protocol !== 'https:' ||
          destination.origin === location.origin || destination.hostname !== state.receipt.host) return false
      try {
        const frame = document.createElement('iframe')
        // A new, isolated document for each pick. No forms, popups, top-level
        // navigation, same-origin privileges, or access to the voting receipt.
        frame.setAttribute('sandbox', 'allow-scripts')
        frame.referrerPolicy = 'no-referrer'
        frame.title = 'Website shared by a stranger — ' + destination.hostname
        frame.src = destination.href
        currentId = state.receipt.id
        host.textContent = destination.hostname
        open.href = destination.href
        content.replaceChildren(frame)
        if (!dialog.open) dialog.showModal()
        update()
        return true
      } catch {
        if (dialog.open) dialog.close()
        clear()
        return false
      }
    }
    return { show, update, toggle }
  }

  function styleWindow(doc) {
    doc.documentElement.lang = 'en'
    doc.documentElement.className = document.documentElement?.className || ''
    const styles = ['/style.css', '/appearance.css']
    try {
      // A blank window may defer stylesheet requests while it is backgrounded.
      // Use only our own loaded rules, with a sheet owned by the new document.
      doc.adoptedStyleSheets = styles.map(path => {
        const source = document.querySelector('link[href="' + path + '"]').sheet
        const sheet = new doc.defaultView.CSSStyleSheet()
        sheet.replaceSync(Array.from(source.cssRules, rule => rule.cssText).join('\n'))
        return sheet
      })
    } catch {
      for (const path of styles) {
        const link = doc.createElement('link')
        link.rel = 'stylesheet'
        link.href = new URL(path, location.origin).href
        doc.head.append(link)
      }
    }
  }

  function pinControls() {
    if (!desktop || !pip?.requestWindow || state.busy || !pin.checked ||
        navigator.userActivation?.isActive === false) return
    openRemote()
  }

  function buildControls(win, root) {
    const doc = win.document
    const host = doc.createElement('strong')
    const status = doc.createElement('p')
    status.setAttribute('role', 'status')
    const controls = document.querySelector('.choices').cloneNode(true)
    controls.querySelector('#score').remove()
    const go = document.querySelector('#elsewhere').cloneNode(true)
    if (win === window) {
      // This copy shares a document with the full, hidden voting page.
      go.removeAttribute('id')
      controls.querySelector('#thumb').id = 'compact-thumb'
      controls.querySelector('use').setAttribute('href', '#compact-thumb')
    }
    for (const button of controls.querySelectorAll('.vote')) {
      button.addEventListener('click', () => {
        if (!state.busy && state.receipt) vote(Number(button.value), state.receipt.id, win === window)
      })
    }
    const back = doc.createElement('button')
    back.className = 'return'
    back.textContent = 'Return'
    back.addEventListener('click', returnHome)
    const flag = doc.createElement('button')
    flag.className = 'return'
    flag.textContent = 'Report'
    flag.addEventListener('click', () => { if (!state.busy && state.receipt) report() })
    controls.append(flag, back)
    go.addEventListener('click', () => {
      if (canExplore() && !state.busy) explore(state.receipt.id, win)
    })
    const offer = doc.createElement('div')
    offer.className = 'remote-offer'
    const open = doc.createElement('a')
    open.className = 'action'
    open.target = '_blank'
    open.rel = 'noopener noreferrer'
    open.referrerPolicy = 'no-referrer'
    open.textContent = 'Open site ↗'
    open.addEventListener('click', accept)
    const decline = doc.createElement('button')
    decline.textContent = 'Stay'
    decline.className = 'return'
    decline.addEventListener('click', stay)
    offer.append(open, decline)
    root.append(host, controls, status, go, offer)
    return { win, root, host, controls, status, go, offer, open, flag }
  }

  function reportPopupOpen() {
    // Count a successful pin once per page, even if a vote reopens the window.
    if (popupReported || !remote || remote.win.closed) return
    popupReported = true
    try {
      window.twq?.('event', 'tw-rnqrs-rnx8g', { conversion_id: crypto.randomUUID() })
    } catch {
      // A blocked or failing pixel must never close the controls or disable pinning.
    }
  }

  async function openRemote() {
    if (opening || (remote && !remote.win.closed)) return
    opening = true
    let win
    try {
      win = await pip.requestWindow({ width: 322, height: 180 })
      if (!pin.checked) return win.close()
      const doc = win.document
      styleWindow(doc)
      doc.title = 'StrangerLinks'
      doc.body.className = 'remote'
      remote = buildControls(win, doc.body)
      win.addEventListener('pagehide', () => {
        if (remote?.win === win) {
          remote = null
          render()
        }
      }, { once: true })
      render()
      reportPopupOpen()
    } catch {
      win?.close()
      if (pin.checked && !state.busy) {
        pin.checked = false
        notify('Couldn’t pin the controls. Return to this tab to vote.')
      }
    } finally {
      opening = false
      // Keep the caret and selection. Never pull focus away from a different
      // control someone picked while the browser was creating the window.
      if (!state.busy && !field.form.hidden &&
          (document.activeElement === field || document.activeElement === pin)) {
        window.focus()
        field.focus({ preventScroll: true })
      }
    }
  }

  function canExplore() {
    const value = state.receipt?.vote
    return state.canExplore && (value === 1 || value === -1)
  }

  function render() {
    viewer?.update()
    const pinned = !!remote && !remote.win.closed
    if (panel) {
      panel.root.classList.toggle('pinned', pinned)
      if (pinned) {
        panel.host.textContent = 'Vote controls pinned'
        panel.host.hidden = false
        panel.controls.hidden = false
        panel.status.hidden = panel.go.hidden = panel.offer.hidden = true
      } else {
        renderControls(panel)
      }
    }
    if (pinned) renderControls(remote)
  }

  function renderControls(remote) {
    const { receipt: current, busy, notice, openLink } = state
    remote.host.textContent = current?.host || 'StrangerLinks'
    remote.host.title = remote.host.textContent
    remote.offer.hidden = !openLink
    remote.controls.hidden = !!openLink
    if (openLink) {
      remote.go.hidden = true
      remote.host.hidden = remote.status.hidden = false
      remote.status.textContent = 'Untrusted website from a stranger. It can change after review.'
      remote.open.href = openLink
      return
    }
    for (const button of remote.controls.querySelectorAll('.vote')) {
      button.disabled = busy || !current
      button.setAttribute('aria-pressed', String(current?.vote === Number(button.value)))
    }
    remote.flag.disabled = busy || !current
    remote.go.hidden = !canExplore()
    remote.go.disabled = busy
    const hint = current ? 'Worth a visit? Cast your vote.' : 'Swap a link to start.'
    remote.status.textContent = notice || (busy ? 'One moment…' : hint)
    // Share the bottom row between the prompt and the next action. A failed
    // request keeps the retry button available alongside its explanation.
    remote.status.hidden = !notice && !remote.go.hidden
    remote.host.hidden = !!notice && !remote.go.hidden
  }

  return {
    get canView() { return !!viewer?.toggle.checked },
    pinControls,
    showPick: viewer?.show,
    get welcome() { return viewer?.toggle.checked ? 'Vote in the top bar as you explore.' : '' },
    sync(snapshot) {
      state = snapshot
      render()
    }
  }
}
