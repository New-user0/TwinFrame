import { api as chrome } from './api'
import { playableOrigin } from '../shared/media'
import { skipIntro, findPlayer, adPlaying, identity, nextEpisode, followNext } from './adapters'
import { startController } from './controller'
const context = globalThis as typeof globalThis & { reelroom?: boolean }
if (!context.reelroom && window === window.top && playableOrigin(location.href)) {
  context.reelroom = true
  const intro = (msg: any, sender: chrome.runtime.MessageSender, reply: (result: any) => void) => {
    if (
      msg?.target === 'liveDelay' &&
      sender.id === chrome.runtime.id &&
      playableOrigin(location.href)
    ) {
      const video = findPlayer()
      if (
        video &&
        video.duration === Infinity &&
        video.seekable.length &&
        [3, 8, 15].includes(msg.delay) &&
        !adPlaying() &&
        location.hostname !== 'www.netflix.com' &&
        location.hostname !== 'netflix.com'
      ) {
        const i = video.seekable.length - 1
        video.currentTime = Math.max(video.seekable.start(i), video.seekable.end(i) - msg.delay)
        reply({ ok: true })
      } else reply({ ok: false })
    }
    if (msg?.target === 'intro' && sender.id === chrome.runtime.id && playableOrigin(location.href))
      reply({ ok: skipIntro() })
  }
  chrome.runtime.onMessage.addListener(intro)
  startController({
    allowed: () => !!playableOrigin(location.href),
    dispose: () => {
      chrome.runtime.onMessage.removeListener(intro)
      context.reelroom = false
    },
    player: findPlayer,
    identity,
    ad: adPlaying,
    next: nextEpisode,
    select: (t) => {
      if (t.state.media.site === 'html5') followNext(t.state.media.key)
    },
  })
}
