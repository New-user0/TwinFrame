// Keep the key non-exportable and local to this installation. History on the host is authoritative.
const db = new Promise((resolve, reject) => {
  const q = indexedDB.open('reelroom', 2)
  q.onupgradeneeded = () => {
    if (!q.result.objectStoreNames.contains('chat'))
      q.result.createObjectStore('chat', { keyPath: ['room', 'id'] })
    q.result.createObjectStore('vault')
  }
  q.onsuccess = () => resolve(q.result)
  q.onerror = () => reject(q.error)
})
async function transaction(name, mode, op) {
  const tx = (await db).transaction(name, mode)
  const q = op(tx.objectStore(name))
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(q?.result)
    tx.onabort = () => reject(tx.error)
  })
}
const range = (room) => IDBKeyRange.bound([room, 0], [room, Number.MAX_SAFE_INTEGER])
const cipher = (async () => {
  const existing = await transaction('vault', 'readonly', (s) => s.get('key'))
  if (existing) return existing
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  await transaction('vault', 'readwrite', (s) => s.add(key, 'key'))
  return key
})()
const algorithm = (room, id, iv) => ({
  name: 'AES-GCM',
  iv,
  additionalData: new TextEncoder().encode(room + '#' + id),
})
async function seal(room, row) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await crypto.subtle.encrypt(
    algorithm(room, row.id, iv),
    await cipher,
    new TextEncoder().encode(JSON.stringify(row)),
  )
  return { room, id: row.id, iv, data }
}
const migrated = (async () => {
  const old = await transaction('chat', 'readonly', (s) => s.getAll())
  for (const row of old)
    if (!row.data) {
      const encrypted = await seal(row.room, row)
      await transaction('chat', 'readwrite', (s) => s.put(encrypted))
    }
})()
export async function cache(room, rows) {
  await migrated
  const entries = await Promise.all(
    rows.filter((m) => !m.private && m.id > 0).map((m) => seal(room, m)),
  )
  await transaction('chat', 'readwrite', (s) => {
    for (const row of entries) s.put(row)
  })
}
export async function clearCache(room) {
  await migrated
  await transaction('chat', 'readwrite', (s) => (room ? s.delete(range(room)) : s.clear()))
}
export async function read(room, days = 0) {
  await migrated
  if (days === -1) return []
  const entries = await transaction('chat', 'readonly', (s) => s.getAll(range(room)))
  const rows = []
  for (const r of entries) {
    try {
      const plain = await crypto.subtle.decrypt(algorithm(room, r.id, r.iv), await cipher, r.data)
      const row = JSON.parse(new TextDecoder().decode(plain))
      if (days > 0 && row.at < Date.now() - days * 86400000)
        await transaction('chat', 'readwrite', (s) => s.delete([room, r.id]))
      else rows.push(row)
    } catch {} // An unreadable cache entry is replaced by history from the host.
  }
  return rows
}
