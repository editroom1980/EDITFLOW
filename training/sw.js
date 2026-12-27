// FIT&EAT の service worker：画面を覚えておき、電波が無くても開けるようにする。新しい版は次に開いたときに入れ替わる
const 版 = 'nagara-d2a4d1d2';
const 部品 = ['./', 'index.html', 'manifest.webmanifest', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png'];
const 山 = 'nagara-yama-1';   // 山の絵・書体・料理の写真。版が替わっても消さない（絵を作り直したら番号を上げる）
self.addEventListener('install', e => { e.waitUntil(caches.open(版).then(c => c.addAll(部品)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('nagara-') && k !== 版 && k !== 山).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.origin !== location.origin || !u.pathname.includes('/training/')) return;   // 字体などはそのまま取りに行く
  // 山の絵と書体は変わらないので「覚えた分が先」（毎回取りに行かず、すぐ出る）
  if (u.pathname.includes('/yama/')){
    e.respondWith(caches.open(山).then(c => c.match(r, {ignoreSearch: true}).then(m => m || fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; }))));
    return;
  }
  // 画面は「まず取りに行き、だめなら覚えた分」。新しい版がすぐ届くように
  e.respondWith(fetch(r).then(res => { const c = res.clone(); caches.open(版).then(x => x.put(r, c)); return res; })
    .catch(() => caches.match(r, {ignoreSearch: true}).then(m => m || caches.match('index.html'))));
});
