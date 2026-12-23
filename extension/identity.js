// The wrapping CryptoKey is non-exportable and saved only in this browser's IndexedDB.
const db = new Promise((resolve, reject) => {
  const q = indexedDB.open('twinframe-identity', 1)
  q.onupgradeneeded = () => q.result.createObjectStore('keys')
  q.onsuccess = () => resolve(q.result)
  q.onerror = () => reject(q.error)
})
async function record(op) {
  const tx = (await db).transaction('keys', 'readwrite')
  const q = op(tx.objectStore('keys'))
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(q.result)
    tx.onabort = () => reject(tx.error)
  })
}
export async function deviceSecret(pin, create) {
  const additionalData = new TextEncoder().encode('Twinframe/v2/' + pin)
  const entry = await record((s) => s.get(pin))
  if (entry)
    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: entry.iv, additionalData },
        entry.key,
        entry.data,
      ),
    )
  if (!create) throw Error('Missing device key')
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ])
  const iv = crypto.getRandomValues(new Uint8Array(12)),
    secret = crypto.getRandomValues(new Uint8Array(32))
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, key, secret)
  await record((s) => s.add({ key, iv, data }, pin))
  return secret
}
