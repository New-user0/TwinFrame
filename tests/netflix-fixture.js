// Installed only on synthetic pages. The video can be moved by this test player's
// own UI. An external direct assignment raises a simulated interruption.
export function installNetflixControls() {
  const v = document.querySelector('video')
  const buttons = document.createElement('div')
  buttons.innerHTML =
    '<button data-uia="control-play-pause">Play or pause</button><button data-uia="control-forward10">Forward</button><button data-uia="control-back10">Back</button><div class="scrubber-bar" style="width:300px;height:12px"></div>'
  document.body.append(buttons)
  const [toggle, forward, back] = buttons.querySelectorAll('button')
  const slider = buttons.querySelector('.scrubber-bar')
  window.uiActions = []
  let expected
  function seek(t, kind) {
    window.uiActions.push(kind)
    expected = t
    v.currentTime = t
  }
  v.addEventListener('seeking', () => {
    if (expected == null || Math.abs(expected - v.currentTime) > 0.3) {
      window.uiActions.push('unexpected seek')
      const warning = document.createElement('div')
      warning.textContent = 'Error Code D7375'
      document.body.append(warning)
    }
    expected = undefined
  })
  toggle.onclick = () => {
    window.uiActions.push(v.paused ? 'play' : 'pause')
    if (v.paused) v.play()
    else v.pause()
  }
  forward.onclick = () =>
    seek(window.forwardTarget ?? v.currentTime + (window.forwardSeconds ?? 10), 'forward')
  back.onclick = () =>
    seek(
      window.stuckRewind
        ? v.currentTime
        : (window.backTarget ?? v.currentTime - (window.backSeconds ?? 10)),
      'back',
    )
  slider.onclick = (e) =>
    seek(((e.clientX - slider.getBoundingClientRect().left) / 300) * v.duration, 'timeline')
  window.enableDragOnly = () => {
    slider.style.position = 'relative'
    const thumb = document.createElement('div')
    thumb.className = 'scrubber-head'
    thumb.style.cssText = 'position:absolute;top:0;width:12px;height:12px;transform:translateX(-50%)'
    const align = () => (thumb.style.left = (100 * v.currentTime) / v.duration + '%')
    align()
    v.addEventListener('timeupdate', align)
    slider.append(thumb)
    slider.onclick = () => window.uiActions.push('ignored timeline')
    let down = false,
      moved = false
    thumb.onmousedown = () => {
      down = true
    }
    thumb.onmousemove = (e) => {
      moved = down && e.buttons === 1
    }
    thumb.onmouseup = (e) => {
      if (down && moved)
        seek(((e.clientX - slider.getBoundingClientRect().left) / 300) * v.duration, 'drag')
      down = moved = false
    }
  }
}
