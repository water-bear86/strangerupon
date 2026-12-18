(() => {
  const home = document.querySelector('#first-find-home')
  const slot = document.querySelector('#first-find-slot')
  const panel = document.querySelector('#first-find')
  const card = document.querySelector('#first-find-card')
  const title = document.querySelector('#first-find-title')
  const share = document.querySelector('#first-find-share')
  const save = document.querySelector('#first-find-save')
  const close = document.querySelector('#first-find-close')
  const note = document.querySelector('#first-find-note')
  let caption = 'I left a new corner of the web on StrangerLinks.'
  const colors = ['#ff672f', '#ffd25a', '#80d2ff', '#c2adff', '#ff99c8']
  let file, animation, generation = 0

  function decorate(ctx, width, height, seed, draw) {
    for (let i = 0; i < 64; i++) {
      const x = ((i * 137.508 + seed) % 367) / 367 * width
      const y = ((i * 67.19) % 193) / 193 * height
      draw(ctx, x, y, i, colors[i % colors.length])
    }
  }

  function paint(number) {
    const ctx = card.getContext('2d')
    if (!ctx) return false
    ctx.fillStyle = '#111329'
    ctx.fillRect(0, 0, 1080, 1080)
    decorate(ctx, 1080, 1080, 12, (c, x, y, i, color) => {
      c.save()
      c.translate(x, y)
      c.rotate(i)
      c.fillStyle = color
      c.fillRect(0, 0, 10 + i % 11, 8)
      c.restore()
    })
    ctx.fillStyle = '#fff5df'
    ctx.fillRect(76, 124, 928, 832)
    ctx.fillStyle = '#263c89'
    ctx.fillRect(76, 124, 928, 99)
    ctx.fillStyle = '#fff5df'
    ctx.font = 'bold 38px monospace'

    ctx.fillStyle = '#ff672f'
    ctx.beginPath()
    ctx.moveTo(413, 396)
    ctx.lineTo(677, 280)
    ctx.lineTo(588, 485)
    ctx.lineTo(542, 417)
    ctx.lineTo(504, 454)
    ctx.lineTo(504, 407)
    ctx.closePath()
    ctx.fill()
    ctx.strokeStyle = '#111329'
    ctx.lineWidth = 8
    ctx.lineJoin = 'round'
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(504, 407)
    ctx.lineTo(677, 280)
    ctx.lineTo(542, 417)
    ctx.stroke()
    ctx.textAlign = 'center'
    ctx.fillStyle = '#111329'
    ctx.font = '900 126px system-ui, sans-serif'
    ctx.fillText('FIRST FIND', 540, 615, 824)
    ctx.font = '38px system-ui, sans-serif'

    ctx.fillStyle = '#ffdf9b'
    ctx.fillRect(128, 732, 824, 95)
    ctx.fillStyle = '#111329'
    ctx.font = 'bold 48px monospace'
    const label = 'Website number: ' + number
    ctx.fillText(label, 540, 795, 775)
    ctx.font = 'bold 33px monospace'
    ctx.fillText('strangerlinks.online', 540, 897)
    return true
  }

  function celebrate(layer) {
    animation?.()
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const canvas = document.createElement('canvas')
    canvas.className = 'first-find-confetti'
    canvas.setAttribute('aria-hidden', 'true')
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    canvas.width = window.innerWidth
    canvas.height = window.innerHeight
    layer.append(canvas)
    let frame
    const stop = () => {
      cancelAnimationFrame(frame)
      canvas.remove()
      if (animation === stop) animation = null
    }
    animation = stop
    const start = performance.now()
    function tick(now) {
      const t = (now - start) / 1050
      if (t >= 1 || !canvas.isConnected) return stop()
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.globalAlpha = Math.min(1, (1 - t) * 4)
      decorate(ctx, canvas.width, canvas.height, 61, (c, x, y, i, color) => {
        c.save()
        c.translate(x, y - canvas.height * .52 + canvas.height * t)
        c.rotate(i + t * 7)
        c.fillStyle = color
        c.fillRect(-6, -4, 12, 8)
        c.restore()
      })
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
  }

  function say(text) {
    note.hidden = !text
    note.textContent = text
  }
  save.addEventListener('click', () => {
    if (!file) return
    const link = document.createElement('a')
    const url = URL.createObjectURL(file)
    link.href = url
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 30_000)
  })
  share.addEventListener('click', async () => {
    if (!file) return
    try {
      if (window.strangerNavigation?.nativeShare) await window.strangerNavigation.shareFile(file, caption)
      else await navigator.share({ files: [file], text: caption })
    } catch (error) {
      if (error.name !== 'AbortError') say(window.strangerNavigation?.nativeShare ? 'Sharing didn’t open. Try again.' : 'Sharing didn’t open. Save the PNG to post it instead.')
    }
  })
  close.addEventListener('click', () => {
    panel.hidden = true
    animation?.()
    const safe = document.querySelector('#handoff-dialog[open] #handoff-title')
    const fallback = [...document.querySelectorAll('#swap input, #receipt button, #another')]
      .find(control => control.getClientRects().length && !control.disabled)
    ;(safe || fallback)?.focus()
  })

  window.firstFind = {
    show(reward, layer) {
      const host = reward?.host
      const number = reward?.number
      if (!Number.isSafeInteger(number) || number < 1) return
      if (typeof host !== 'string' || !/^[a-z0-9.-]{1,254}$/i.test(host)) return
      this.clear()
      const currentGeneration = generation
      ;(layer ? slot : home).append(panel)
      share.hidden = true
      save.disabled = true
      save.hidden = !!window.strangerNavigation?.nativeShare
      say('')
      title.textContent = 'First find! You’re the first to add ' + host + '.'
      caption = 'FIRST FIND | Website number: ' + number + ' | strangerlinks.online'
      card.setAttribute('aria-label', caption)
      panel.hidden = false
      if (reward.recovered !== true) celebrate(layer || document.body)
      if (!paint(number)) return say('The share image couldn’t load on this browser.')
      card.toBlob(blob => {
        if (currentGeneration !== generation) return
        if (!blob) return say('The share image couldn’t load on this browser.')
        file = new File([blob], 'strangerlinks-first-find.png', { type: 'image/png' })
        save.disabled = false
        try { share.hidden = !(window.strangerNavigation?.nativeShare || (navigator.share && navigator.canShare?.({ files: [file] }))) }
        catch { share.hidden = true }
      }, 'image/png')
    },
    clear() {
      generation++
      file = null
      panel.hidden = true
      animation?.()
    },
    returnHome() {
      if (panel.parentElement === slot) {
        animation?.()
        home.append(panel)
      }
    }
  }
})()
