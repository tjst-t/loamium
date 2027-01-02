/*
 * つながらないときに、ブラウザのエラー画面の代わりに offline.html を出すだけの Service Worker (task #43)。
 *
 * 画面のコードもノートも控えない。控えると、更新したのに古い画面が出たり、
 * 端末にノートの写しが残ったりする。書きかけの編集は drafts.ts が守っている。
 */
const CACHE = 'loamium-offline-v1'
const OFFLINE = '/offline.html'

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.add(new Request(OFFLINE, { cache: 'reload' })))
    .then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  // 旧版の loamium-app-shell-v1 もここで消える
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((key) => key.startsWith('loamium-') && key !== CACHE).map((key) => caches.delete(key))))
    .then(() => self.clients.claim()))
})

self.addEventListener('fetch', (event) => {
  // 画面を開くときだけ。API・添付・JS・CSS はブラウザに任せる
  if (event.request.mode !== 'navigate') return
  if (new URL(event.request.url).pathname.startsWith('/api/')) return
  event.respondWith(fetch(event.request).catch(async () => (await caches.match(OFFLINE)) ?? Response.error()))
})
