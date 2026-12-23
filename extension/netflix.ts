import { engine } from './engine'
// Netflix owns the media pipeline. Treat its video element as read-only.
type Operation = 'play' | 'pause' | 'seek'
const controls = {
  play: '[data-uia="control-play-pause"],[data-uia="control-play"],button[aria-label="Play" i]',
  pause: '[data-uia="control-play-pause"],[data-uia="control-pause"],button[aria-label="Pause" i]',
  back: '[data-uia="control-back10"],[data-uia="control-rewind10"],button[aria-label*="back 10" i],button[aria-label*="rewind 10" i]',
  forward: '[data-uia="control-forward10"],button[aria-label*="forward 10" i]',
}
function visible(root: ParentNode, selector: string) {
  return [...root.querySelectorAll<HTMLElement>(selector)].find(
    (el) =>
      el.getClientRects().length &&
      getComputedStyle(el).visibility !== 'hidden' &&
      !el.matches(':disabled,[aria-disabled=true]'),
  )
}
function rootFor(v: HTMLVideoElement) {
  return v.closest('[data-uia="player"],.watch-video') || document
}
function timeline(root: ParentNode) {
  return (
    visible(root, '.scrubber-bar') ||
    visible(
      root,
      '[data-uia="timeline"] [role="slider"],[data-uia="timeline"][role="slider"],[data-uia="timeline"]',
    )
  )
}
export function netflixControls(v: HTMLVideoElement) {
  const root = rootFor(v)
  return {
    toggle: !!visible(root, v.paused ? controls.play : controls.pause),
    forward: !!visible(root, controls.forward),
    back: !!visible(root, controls.back),
    timeline: !!timeline(root),
  }
}
let moveRight = false
export function showNetflixControls(v: HTMLVideoElement) {
  const rect = v.getBoundingClientRect()
  moveRight = !moveRight
  const clientX = rect.left + rect.width * (moveRight ? 0.52 : 0.48)
  const clientY = rect.top + rect.height / 2
  // Player overlays can be siblings of the video. Send movement where the
  // pointer would actually land, scoped to this player's own container.
  const root = rootFor(v)
  const hit = document.elementFromPoint(clientX, clientY)
  const surface = root !== document && hit && root.contains(hit) ? hit : v
  const args = { bubbles: true, view: window, clientX, clientY }
  surface.dispatchEvent(
    new PointerEvent('pointermove', {
      ...args,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    }),
  )
  surface.dispatchEvent(new MouseEvent('mousemove', args))
}
// A rewind can also undo the playback just before a forward step. Try one
// button press for a return of up to 15 s, then verify the exact destination.
export function netflixStep(delta: number) {
  return !!engine.step_button(delta)
}
export function netflixCommand(
  v: HTMLVideoElement,
  op: Operation,
  position = 0,
  timelineOnly = false,
  current: () => boolean = () => true,
): string | undefined {
  if (!v.isConnected || v.error || v.readyState < 1 || v.seeking || v.ended) return
  const root = rootFor(v)
  if (op !== 'seek') {
    if (v.paused !== (op === 'play')) return 'already set'
    const toggle = visible(root, controls[op])
    if (!toggle) return
    toggle.click()
    return 'Netflix ' + op + ' button'
  }
  if (
    !Number.isFinite(v.duration) ||
    v.duration <= 0 ||
    !Number.isFinite(position) ||
    position < 0 ||
    position >= v.duration
  )
    return
  const delta = position - v.currentTime
  if (!timelineOnly && netflixStep(delta)) {
    const step = visible(root, delta < 0 ? controls.back : controls.forward)
    if (step) {
      step.click()
      return delta < 0 ? 'Netflix rewind button' : 'Netflix forward button'
    }
  }
  const bar = timeline(root)
  if (!bar) return
  const rect = bar.getBoundingClientRect()
  if (rect.width < 50 || rect.height <= 0) return
  const x = Math.min(
    Math.ceil(rect.right) - 1,
    Math.max(Math.ceil(rect.left), Math.round(rect.left + (position / v.duration) * rect.width)),
  )
  const y = rect.top + rect.height / 2
  // A short seek can land on the thumb itself. Drag it if its location agrees
  // with the player clock. Keep the click path for tracks without a visible thumb.
  const track = bar.closest('[data-uia="timeline"],.scrubber-container') || bar
  const thumb = visible(track, '.scrubber-head,[data-uia="timeline-pin"]')
  const head = thumb?.getBoundingClientRect()
  const start = head && head.left + head.width / 2
  const currentX = rect.left + (v.currentTime / v.duration) * rect.width
  const args = { bubbles: true, cancelable: true, view: window, clientY: y, button: 0 }
  function mouse(surface: Element, action: string, clientX: number, buttons: number) {
    surface.dispatchEvent(
      new PointerEvent('pointer' + action, {
        ...args,
        clientX,
        buttons,
        pointerType: 'mouse',
        pointerId: 1,
        isPrimary: true,
      }),
    )
    surface.dispatchEvent(new MouseEvent('mouse' + action, { ...args, clientX, buttons }))
  }
  // Let the player process mouse-down before releasing the timeline. A drag
  // or press may already have moved the playhead, in which case skip the click.
  const origin = v.currentTime
  function release(surface: Element, click: boolean) {
    const finish = () => {
      if (!surface.isConnected || !v.isConnected || v.error || !current()) {
        surface.dispatchEvent(
          new PointerEvent('pointercancel', { ...args, pointerId: 1, pointerType: 'mouse' }),
        )
        return
      }
      mouse(surface, 'up', x, 0)
      if (click && !v.seeking && Math.abs(v.currentTime - origin) < 0.25)
        surface.dispatchEvent(new MouseEvent('click', { ...args, clientX: x, detail: 1 }))
    }
    if (v.paused && !document.hidden) window.setTimeout(finish, 100)
    else finish()
  }
  if (
    thumb &&
    head &&
    head.width > 0 &&
    start !== undefined &&
    Math.abs(start - currentX) <= 3 &&
    Math.round(start) !== x &&
    Math.abs(head.top + head.height / 2 - y) <= 12
  ) {
    mouse(thumb, 'move', start, 0)
    mouse(thumb, 'down', start, 1)
    mouse(thumb, 'move', x, 1)
    release(thumb, false)
    return 'Netflix timeline drag'
  }
  const hit = document.elementFromPoint(x, y)
  const surface =
    hit && (bar.contains(hit) || (track.contains(hit) && !hit.closest('button,a'))) ? hit : bar
  mouse(surface, 'move', x, 0)
  mouse(surface, 'down', x, 1)
  release(surface, true)
  return 'Netflix timeline'
}
