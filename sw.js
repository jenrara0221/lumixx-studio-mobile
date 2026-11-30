const cache='lumixx-mobile-pages-4';
const files=['./','./index.html','./app.js','./storage-bytes.js','./material-check.js','./style.css','./model.js','./audio-clock.js','./zip.js','./preview-timing.js','./Montserrat.ttf','./OFL-Montserrat.txt','./manifest.webmanifest','./icon-192.png','./icon-512.png'];
self.addEventListener('install',e=>e.waitUntil(caches.open(cache).then(c=>c.addAll(files))));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key.startsWith('lumixx-mobile-')&&key!==cache).map(key=>caches.delete(key)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
 if(e.request.method!=='GET'||!files.some(path=>new URL(path,self.registration.scope).href===e.request.url)&&!(e.request.mode==='navigate'&&e.request.url.startsWith(self.registration.scope)))return;
 e.respondWith(caches.open(cache).then(async c=>await c.match(e.request.mode==='navigate'?'./':e.request)??fetch(e.request)));
});


