export async function within(promise, ms, action) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(Error(action + ' timed out. Open the episode tab and check that it responds.')),
          ms,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

// Executed in the isolated world. Only the small status object leaves the tab.
export function readNetflixStatus() {
  const text = document.body?.innerText || ''
  const match =
    text.match(/\b(?:D7375|D7020)\b/i) ||
    text.match(/\bError\s*Code\s*:?\s*([A-Z]\d{4}(?:-[A-Z0-9]+)*)\b/i)
  if (match || /pardon the interruption/i.test(text)) {
    return { kind: 'interruption', code: (match?.[1] || match?.[0] || '').toUpperCase() }
  }
  if (!/\/watch\/\d+/.test(location.pathname)) return { kind: 'not-episode' }
  const candidates = Array.from(document.querySelectorAll('video')).filter(
    (v) => v.getClientRects().length && getComputedStyle(v).visibility !== 'hidden',
  )
  const video = candidates.sort(
    (a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight,
  )[0]
  if (!video) return { kind: 'no-video' }
  if (video.error) return { kind: 'media-error', code: video.error.code }
  if (video.readyState < 2 || video.seeking || !Number.isFinite(video.duration))
    return { kind: 'loading' }
  return { kind: 'ready', paused: video.paused, position: video.currentTime }
}

export async function netflixStatus(tabId) {
  const [result] = await within(
    chrome.scripting.executeScript({
      target: { tabId },
      func: readNetflixStatus,
      injectImmediately: true,
    }),
    5000,
    'Reading Netflix status',
  )
  const status = result?.result
  if (!status) throw Error('No response from the Netflix tab.')
  if (status.kind === 'interruption')
    throw Error(
      'Netflix interruption' +
        (status.code ? ' ' + status.code : '') +
        '. Resume normal playback on Netflix before testing.',
    )
  if (status.kind === 'media-error')
    throw Error('Browser video error ' + status.code + '. Check playback on Netflix before testing.')
  return status
}

export async function waitForNetflix(tabId) {
  const until = Date.now() + 12000
  let previous, latest
  do {
    latest = await netflixStatus(tabId)
    if (latest.kind === 'ready' && previous?.kind === 'ready' && previous.paused === latest.paused)
      return latest
    previous = latest
    await new Promise((resolve) => setTimeout(resolve, 400))
  } while (Date.now() < until)
  if (latest.kind === 'not-episode') throw Error('Open an episode on Netflix first.')
  if (latest.kind === 'no-video') throw Error('No visible video was found on the Netflix watch page.')
  throw Error('The Netflix video did not finish loading within 12 seconds.')
}
