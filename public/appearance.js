// Paint the XP landscape only when selected.
;(() => {
  function panorama(canvas) {
    const w = (canvas.width = 1750),
      h = (canvas.height = 1000)
    const c = canvas.getContext('2d', { alpha: false })
    if (!c) return
    const data = c.createImageData(w, h),
      pixels = data.data
    let seed = 85488
    const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const field = Float32Array.from({ length: 65536 }, () => rand() - 0.5)
    const blend = (a, b, t) => a + (b - a) * t,
      sat = (n) => Math.min(1, Math.max(0, n)),
      smooth = (n) => n * n * (3 - 2 * n)
    function noise(x, y) {
      const x0 = Math.floor(x),
        y0 = Math.floor(y),
        dx = smooth(x - x0),
        dy = smooth(y - y0),
        j = x0 + 256 * y0
      return blend(
        blend(field[j & 65535], field[(j + 1) & 65535], dx),
        blend(field[(j + 256) & 65535], field[(j + 257) & 65535], dx),
        dy
      )
    }
    function f(x, y) {
      let n = 0,
        amp = 1
      for (let i = 0; i < 6; i++) {
        n += noise(x, y) * amp
        const a = 1.8 * x - y
        y = x + 1.8 * y
        x = a
        amp *= 0.52
      }
      return n
    }
    const clouds = [
      [0.015, 0.198, 0.135, 0.085],
      [0.115, 0.237, 0.137, 0.063],
      [0.055, 0.134, 0.054, 0.055],
      [0.252, 0.07, 0.116, 0.045],
      [0.81, 0.176, 0.145, 0.073],
      [0.895, 0.151, 0.063, 0.072],
      [0.987, 0.26, 0.1, 0.051],
      [0.784, 0.334, 0.115, 0.053],
      [0.104, 0.415, 0.12, 0.048],
      [0.956, 0.408, 0.084, 0.036],
      [0.35, 0.231, 0.15, 0.07],
      [0.521, 0.295, 0.144, 0.062]
    ]
    for (let i = 0; i < w; i++) {
      const x = i / w
      const front = 0.795 + 0.056 * Math.sin(5.65 * x + 0.24) - 0.06 * x + 0.01 * Math.cos(13 * x)
      const mid = 0.621 - 0.043 * Math.sin(6.45 * x + 0.58) + 0.025 * x + 0.009 * Math.cos(14 * x)
      const back = 0.59 + 0.026 * Math.sin(14 * x) + 0.019 * f(x * 16, 23) + 0.006 * noise(x * 125, 3)
      for (let j = 0; j < h; j++) {
        const y = j / h,
          k = (i + j * w) * 4,
          g = rand() - 0.5
        let r, b, v
        if (y < Math.min(back, mid)) {
          const q = sat(y / 0.64),
            t = q * q
          r = 9 + 168 * t
          v = 76 + 151 * q ** 0.78
          b = 188 + 72 * q ** 0.58
          const m = f(x * 18, y * 13)
          let den = -2
          for (const [cx, cy, rx, ry] of clouds) {
            if (Math.abs(y - cy) > ry * 1.8) continue
            const dx = (x - cx) / rx,
              dy = (y - cy) / ry
            den = Math.max(den, 1 - dx * dx - dy * dy)
          }
          const detail = f(x * 44, y * 27)
          den = Math.max(den + 0.89 * m + 0.58 * detail, m * 1.7 + detail * 0.54 - 1.17 + (y - 0.365) * 3)
          const near = sat((den + 0.35) * 0.69),
            lum = sat(0.96 + 0.33 * detail + 0.12 * m - 0.22 * den)
          const a = sat(near + sat(den * 3) * 0.47 + 0.12 * sat(0.5 + noise(x * 8, y * 36)) * q)
          r = blend(r, 185 + 86 * lum, a)
          v = blend(v, 208 + 53 * lum, a)
          b = blend(b, 235 + 25 * lum, a)
        } else if (y < mid) {
          const l = 18 * f(x * 40, y * 29) + 6 * g
          r = 74 + l
          v = 134 + l
          b = 167 + l
        } else {
          const ahead = y > front,
            depth = ahead ? y - front : y - mid
          const n = f(x * 10, 16 * y),
            grain = g * 30 + noise(x * 660, y * 1400) * 21 + noise(x * 262, y * 590) * 12
          const stripes = Math.sin(630 * (y - 0.024 * Math.sin(7 * x))) * 1.8
          const l = grain * (0.52 + depth * 2.7) + 13 * n + stripes
          const t = sat(
            (ahead ? 0.84 - depth * 3 : 1 - depth * 3.2) + 0.12 * Math.sin(x * 9 + 2) + n * 0.14
          )
          r = 29 + t * 123 + l
          v = 98 + t * 100 + l
          b = 17 + t * 16 + l * 0.58
          if (ahead) {
            r -= 28
            v -= 11
            b += 3
          }
        }
        pixels[k] = r + g * 3
        pixels[k + 1] = v + g * 3
        pixels[k + 2] = b + g * 3
        pixels[k + 3] = 255
      }
    }
    c.putImageData(data, 0, 0)
    for (let i = 0; i < 69000; i++) {
      const x = rand() * w,
        y = (0.68 + 0.32 * rand()) * h,
        dist = (y / h - 0.65) * 3
      c.strokeStyle = rand() > 0.55 ? 'rgba(235,255,116,.19)' : 'rgba(17,70,14,.23)'
      c.beginPath()
      c.moveTo(x, y)
      c.lineTo(x + rand() * 2 * dist, y - rand() * 6 * dist)
      c.stroke()
    }
  }

  const by = (id) => document.getElementById(id)
  const root = document.documentElement,
    shell = by('shell'),
    start = by('start'),
    menu = by('startList'),
    mode = by('mode')
  const closeStart = () => {
    menu.hidden = true
    start.setAttribute('aria-expanded', 'false')
  }
  const restore = () => {
    shell.classList.remove('minimized')
    by('task').hidden = false
    closeStart()
  }
  const center = () => {
    shell.style.transform = ''
    offsetX = offsetY = 0
  }
  let offsetX = 0,
    offsetY = 0,
    painted = false
  const isMac = () => root.classList.contains('platinum')
  const clock = () => {
    const time = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    by('clock').textContent = by('platinumClock').textContent = time
  }
  clock()
  setInterval(clock, 15000)

  const macBar = by('macbar')
  const shade = (on) => {
    if (on && !shell.classList.contains('shaded')) {
      shell.style.setProperty(
        '--rolled-height',
        Math.max(0, shell.offsetHeight - by('caption').offsetHeight - 3) + 'px'
      )
    }
    shell.classList.toggle('shaded', on)
    by('min').title = by('min').ariaLabel = isMac() ? (on ? 'Unroll window' : 'Roll up window') : 'Minimize'
  }
  const front = () => {
    restore()
    shade(false)
    center()
  }
  function switchAppearance(theme) {
    if (!['xp', 'original', 'platinum'].includes(theme)) theme = 'platinum'
    for (const d of document.querySelectorAll('#macbar details')) d.open = false
    shell.classList.remove('maximized')
    mode.value = theme
    const mac = theme === 'platinum',
      xp = theme === 'xp'
    root.className = mac ? 'desktop platinum' : xp ? 'desktop xp' : ''
    by('problem').ariaLabel = mac || xp ? 'Feedback' : 'I think I found a problem'
    front()
    by('max').title = by('max').ariaLabel = mac ? 'Zoom window' : 'Maximize'
    for (const btn of document.querySelectorAll('[data-appearance]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.appearance === theme))
    }
    document.querySelector('meta[name="theme-color"]').content = mac
      ? '#485c9a'
      : xp
        ? '#176ee3'
        : '#fff8e6'
    if (xp && !painted) {
      painted = true
      requestAnimationFrame(() => panorama(by('hills')))
    }
    try {
      localStorage.setItem('strangerlinks-appearance', theme)
    } catch {}
    const pip = window.documentPictureInPicture?.window?.document
    if (pip) pip.documentElement.className = root.className
  }
  mode.onchange = () => switchAppearance(mode.value)
  let initial = 'platinum'
  try {
    initial = localStorage.getItem('strangerlinks-appearance') || initial
  } catch {}
  switchAppearance(initial)
  by('changeMode').onclick = () => switchAppearance('original')
  by('launch').onclick = front
  by('min').onclick = () =>
    isMac() ? shade(!shell.classList.contains('shaded')) : shell.classList.add('minimized')
  by('exit').onclick = () => {
    shell.classList.add('minimized')
    by('task').hidden = true
  }
  by('max').onclick = () => {
    shade(false)
    center()
    const max = shell.classList.toggle('maximized')
    by('max').title = by('max').ariaLabel = max ? 'Restore window' : isMac() ? 'Zoom window' : 'Maximize'
  }
  by('task').onclick = () => shell.classList.toggle('minimized')
  const cap = by('caption')
  cap.ondblclick = (e) => {
    if (!e.target.closest('button')) by(isMac() ? 'min' : 'max').click()
  }
  cap.onpointerdown = (e) => {
    if (
      e.target.closest('button') ||
      shell.classList.contains('maximized') ||
      innerWidth <= 870 ||
      e.button
    )
      return
    const x = e.clientX,
      y = e.clientY,
      rect = shell.getBoundingClientRect(),
      ox = offsetX,
      oy = offsetY
    cap.setPointerCapture(e.pointerId)
    let moved = false
    cap.onpointermove = (p) => {
      moved = moved || Math.abs(p.clientX - x) + Math.abs(p.clientY - y) > 3
      offsetX = ox + Math.max(4 - rect.left, Math.min(innerWidth - 4 - rect.right, p.clientX - x))
      offsetY =
        oy +
        Math.max(
          (isMac() ? 31 : 4) - rect.top,
          Math.min(Math.max(0, innerHeight - 46 - rect.bottom), p.clientY - y)
        )
      if (moved) shell.style.transform = 'translate(' + offsetX + 'px,' + offsetY + 'px)'
    }
    cap.onlostpointercapture = () => {
      cap.onpointermove = null
    }
  }
  window.addEventListener('resize', center)
  start.onclick = () => {
    menu.hidden = !menu.hidden
    start.setAttribute('aria-expanded', String(!menu.hidden))
  }
  const closePanels = (except = null) => {
    for (const d of macBar.querySelectorAll('details[open]')) if (d !== except) d.open = false
  }
  document.addEventListener('pointerdown', (e) => {
    if (!menu.contains(e.target) && !start.contains(e.target)) closeStart()
    if (!macBar.contains(e.target)) closePanels()
  })
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    if (!menu.hidden) {
      closeStart()
      start.focus()
    }
    const s = macBar.querySelector('details[open] summary')
    if (s) {
      closePanels()
      s.focus()
    }
  })
  for (const d of macBar.querySelectorAll('details')) {
    const summary = d.querySelector('summary')
    summary.onclick = () => closePanels(d)
    d.addEventListener('pointerenter', (event) => {
      if (event.pointerType === 'mouse' && !d.open && macBar.querySelector('details[open]')) {
        closePanels(d)
        d.open = true
      }
    })
    d.addEventListener('keydown', (e) => {
      if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
      e.preventDefault()
      closePanels(d)
      d.open = true
      const menuItems = Array.from(d.querySelectorAll('button'))
      const before = menuItems.indexOf(document.activeElement)
      menuItems[
        (before + (e.key === 'ArrowDown' ? 1 : before < 0 ? 0 : -1) + menuItems.length) % menuItems.length
      ].focus()
    })
  }
  for (const btn of document.querySelectorAll('[data-appearance]'))
    btn.onclick = () => switchAppearance(btn.dataset.appearance)
  for (const btn of document.querySelectorAll('[data-launch]'))
    btn.onclick = () => {
      closePanels()
      closeStart()
      by(btn.dataset.launch).click()
    }
  macBar.addEventListener('focusout', (e) => {
    if (e.relatedTarget && !macBar.contains(e.relatedTarget)) closePanels()
  })
  by('strip-tab').onclick = () => {
    by('strip-tab').setAttribute('aria-expanded', String(!by('strip').classList.toggle('folded')))
  }
  by('macAbout').onclick = () => {
    closePanels()
    by('macInfo').showModal()
  }
  by('macTrash').onclick = () => {
    closePanels()
    const field = by('url')
    const canClear = !!field.value && !field.disabled && !by('swap').hidden
    by('clear-address').disabled = !canClear
    by('clear-prompt').textContent = canClear
      ? 'Clear the address you typed? Your swaps and votes will stay the same.'
      : 'There’s no unsent address to clear.'
    by('macConfirm').showModal()
  }
  by('clear-address').onclick = () => {
    const field = by('url')
    by('macConfirm').close()
    if (!field.disabled && !by('swap').hidden) {
      field.value = ''
      field.dispatchEvent(new Event('input', { bubbles: true }))
      front()
    }
  }
  by('showAddress').onclick = () => {
    closePanels()
    front()
    if (!by('next').hidden && !by('another').hidden) by('another').click()
    if (!by('swap').hidden) by('url').focus()
    else by('receipt').querySelector('button').focus()
  }
})()
