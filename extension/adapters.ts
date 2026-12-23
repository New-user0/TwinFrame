import { describe, platform } from '../shared/media.js'

type Adapter = { video: string; next: string; ad: string; episode?: string }
const sites: Record<string, Adapter> = {
  youtube: {
    video: '#movie_player video.html5-main-video',
    next: '.ytp-next-button:not([aria-disabled="true"])',
    ad: '#movie_player.ad-showing,#movie_player.ad-interrupting',
  },
  netflix: {
    video: '.watch-video video,.VideoContainer video',
    next: '[data-uia="control-next"],[data-uia="next-episode-seamless-button"],[data-uia="next-episode-seamless-button-draining"]',
    ad: '[data-uia="ad-countdown"],[data-uia="ad-badge"]',
  },
  hotstar: {
    video: '[class*="player" i] video',
    next: '[data-testid="next-episode"],button[aria-label*="next episode" i]',
    ad: '[data-testid="ad-timer"],[class*="ad-countdown" i]',
  },
  prime: {
    video: '.webPlayerSDKContainer video,.atvwebplayersdk-player-container video',
    next: '.atvwebplayersdk-nextupcard-button,button[aria-label*="next episode" i]',
    ad: '.atvwebplayersdk-adtimeindicator-text,[class*="adCountdown"],.atvwebplayersdk-ad-timer,[data-testid="ad-countdown"]',
    episode: '[data-testid="episode-title"],.atvwebplayersdk-subtitle-text',
  },
  sony: {
    video: '.video-js video,[class*="player" i] video',
    next: '[data-testid="nextEpisode"],button[aria-label*="next episode" i],.vjs-next-button',
    ad: '.vjs-ad-playing,.ima-ad-countdown',
  },
  html5: {
    video: 'video',
    next: 'a[rel="next"],button[aria-label="Next episode" i]',
    ad: '.vjs-ad-playing,[data-ad-playing="true"]',
  },
}
const adapter = sites[platform(location.hostname)]
const visible = (el: Element) =>
  !!el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden'
export const adPlaying = () => Array.from(document.querySelectorAll(adapter.ad)).some(visible)
export const area = (v: HTMLVideoElement) => v.clientWidth * v.clientHeight
export function findPlayer() {
  const candidates = Array.from(document.querySelectorAll<HTMLVideoElement>('video')).filter(
    visible,
  )
  const score = (v: HTMLVideoElement) => area(v) * (v.matches(adapter.video) ? 2 : 1)
  return candidates.sort((a, b) => score(b) - score(a))[0]
}
function pageIdentity(url: URL, title: string) {
  const d = describe(url.href, title)
  if (d.site === 'html5') {
    // Keep generic page URLs local. Include common playlist selectors in the identifier.
    const selectors = ['episode', 'v', 'id', 'video'].map((k) => url.searchParams.get(k)).join('|')
    let hash = 0
    for (const c of d.key + selectors) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) | 0
    d.key = 'html5:' + location.hostname + ':' + String(hash >>> 0)
  }
  return d
}
export function identity() {
  const title =
    (adapter.episode && document.querySelector(adapter.episode)?.textContent) || document.title
  return pageIdentity(new URL(location.href), title)
}
export function followNext(key: string) {
  if (platform(location.hostname) !== 'html5' || identity().key === key || adPlaying()) return
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[rel~="next"][href]')) {
    const url = new URL(link.href)
    if (url.origin === location.origin && pageIdentity(url, '').key === key) {
      location.assign(url.href)
      break
    }
  }
}
export function nextEpisode() {
  const next = Array.from(document.querySelectorAll<HTMLElement>(adapter.next)).find(visible)
  if (next instanceof HTMLAnchorElement && new URL(next.href).origin !== location.origin) return
  next?.click()
}
export function skipIntro() {
  if (adPlaying() || !findPlayer()) return false
  const el = Array.from(document.querySelectorAll<HTMLElement>('button,[role="button"]')).find(
    (x) =>
      visible(x) &&
      !(x as HTMLButtonElement).disabled &&
      (['player-skip-intro', 'player-skip-recap', 'player-skip-intro-button'].includes(
        x.getAttribute('data-uia') || '',
      ) ||
        /^(skip (intro|recap|opening|previously on)|skipintro|skiprecap)$/i.test(
          (x.getAttribute('aria-label') || x.innerText || '').trim().slice(0, 64),
        )),
  )
  if (el) {
    el.click()
    return true
  }
  return false
}
