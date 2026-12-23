// Site URLs are reconstructed from bounded identifiers. No signed playback URLs travel to peers.
const services = {
  youtube: ['www.youtube.com', 'youtube.com', 'm.youtube.com'],
  netflix: ['www.netflix.com', 'netflix.com'],
  hotstar: ['www.hotstar.com', 'hotstar.com', 'www.jiohotstar.com', 'jiohotstar.com'],
  prime: [
    'www.primevideo.com',
    'primevideo.com',
    'www.amazon.in',
    'www.amazon.com',
    'www.amazon.co.uk',
  ],
  sony: ['www.sonyliv.com', 'sonyliv.com'],
}
export function platform(host) {
  return Object.keys(services).find((k) => services[k].includes(host)) || 'html5'
}
// Browser consent is separate. Only exact HTTPS hosts declared in this build are eligible.
export function siteOrigins() {
  const m = (globalThis.browser ?? globalThis.chrome).runtime.getManifest()
  return [...(m.optional_host_permissions ?? []), ...(m.host_permissions ?? [])]
    .filter((p) => /^https:\/\/[a-z0-9.-]{1,253}\/\*$/.test(p))
    .map((p) => p.slice(0, -2))
}
export function playableOrigin(href) {
  if (typeof href !== 'string' || href.length > 8192) return ''
  try {
    const u = new URL(href)
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      !siteOrigins().includes(u.origin)
    )
      return ''
    if (platform(u.hostname) !== 'html5' && !describe(href, '').url) return ''
    return u.origin
  } catch {
    return ''
  }
}
export function describe(href, title) {
  if (typeof href !== 'string' || href.length > 8192) throw Error('Unsupported video address')
  const u = new URL(href),
    site = platform(u.hostname),
    path = u.pathname
  let id, url
  if (u.protocol === 'https:' && !u.port && !u.username && !u.password) {
    if (site === 'youtube') {
      id =
        path === '/watch'
          ? u.searchParams.get('v')
          : path.match(/^\/(?:shorts|embed)\/([\w-]+)/)?.[1]
      if (id && /^[\w-]{6,25}$/.test(id)) {
        const list = u.searchParams.get('list')
        url =
          u.origin + '/watch?v=' + id + (list && /^[\w-]{1,100}$/.test(list) ? '&list=' + list : '')
      }
    }
    if (site === 'netflix') {
      id = path.match(/^\/(?:[a-z-]{1,12}\/)?watch\/(\d{1,25})\/?$/i)?.[1]
      if (id) url = u.origin + '/watch/' + id
    }
    if (site === 'prime' && (!u.hostname.includes('amazon.') || path.startsWith('/gp/video/'))) {
      id = path.match(/\/(?:detail|dp)\/(?:[^/]+\/)?([A-Z0-9]{8,32})(?:\/|$)/i)?.[1]
      if (id)
        url =
          u.origin + (u.hostname.includes('primevideo.') ? '/detail/' : '/gp/video/detail/') + id
    }
    if (site === 'hotstar' || site === 'sony') {
      const matches = path.length <= 1400 && path.match(/\d{6,}/g)
      if (
        matches &&
        /^\/[\w%./-]+$/.test(path) &&
        /\/(?:shows|tv|movies|sports|clips|watch|episodes|videos|series)\//.test(path)
      ) {
        id = matches.at(-1)
        url = u.origin + path
      }
    }
  }
  return {
    site,
    key: site + ':' + (url ? id : u.origin + path),
    title: String(title).slice(0, 180),
    url: url || '',
  }
}

export function validMedia(m) {
  if (
    !m ||
    !['youtube', 'netflix', 'hotstar', 'prime', 'sony', 'html5', 'file'].includes(m.site) ||
    typeof m.title !== 'string' ||
    m.title.length > 180 ||
    typeof m.key !== 'string' ||
    m.key.length > 1024 ||
    !m.key.startsWith(m.site + ':') ||
    typeof m.url !== 'string' ||
    m.url.length > 1500
  )
    return false
  if (!m.url)
    return (
      (m.site === 'file' && /^file:[0-9]{1,16}-[a-f0-9]{64}$/.test(m.key)) ||
      (m.site === 'html5' && /^html5:[a-z0-9.-]{1,253}:[0-9]{1,10}$/.test(m.key))
    )
  try {
    const d = describe(m.url, '')
    return d.url === m.url && d.key === m.key
  } catch {
    return false
  }
}
export function privateIP(ip) {
  const a = ip.split('.').map(Number)
  return (
    a.length === 4 &&
    a.join('.') === ip &&
    a.every((x) => Number.isInteger(x) && x >= 0 && x <= 255) &&
    (ip === '127.0.0.1' ||
      a[0] === 10 ||
      (a[0] === 192 && a[1] === 168) ||
      (a[0] === 172 && a[1] >= 16 && a[1] <= 31) ||
      (a[0] === 100 && a[1] >= 64 && a[1] <= 127))
  )
}
