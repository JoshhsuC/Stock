// 台股掃描器 service worker：網頁檔案存在手機裡，有網路時自動更新
// 只處理本網站的網頁檔案；報價 API、登入（/api/）一律直接連網，不快取
const CACHE='stock-v1';
const ASSETS=['./','./index.html','./manifest.json','./icon-192.png','./icon-512.png','./apple-touch-icon.png'];
self.addEventListener('install',e=>{
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS)).then(()=>self.skipWaiting()));
});
self.addEventListener('activate',e=>{
  e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));
});
self.addEventListener('fetch',e=>{
  const req=e.request,u=new URL(req.url);
  if(req.method!=='GET'||u.origin!==self.location.origin||u.pathname.includes('/api/')) return;
  // 先連網拿最新版，沒網路時用手機裡的版本
  e.respondWith(fetch(req).then(r=>{
    if(r.ok){const cp=r.clone();caches.open(CACHE).then(c=>c.put(req,cp));}
    return r;
  }).catch(()=>caches.match(req).then(r=>r||caches.match('./index.html'))));
});
