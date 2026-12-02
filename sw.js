// Service worker: guarda o app no aparelho para abrir sem internet.
// As consultas RDAP (outros domínios) passam direto, sem cache.
const VERSAO_CACHE = 'oraculo-v2.0.0-2';
const ARQUIVOS = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/analise.js', 'js/armazenamento.js', 'js/csv.js', 'js/notas.js', 'js/numeros.js', 'js/vencimentos.js',
  'dados/vocabulario.json', 'icones/icone.svg', 'icones/icone-192.png', 'icones/icone-512.png', 'icones/icone-maskable-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSAO_CACHE).then((c) => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((nomes) => Promise.all(nomes.filter((n) => n.startsWith('oraculo-') && n !== VERSAO_CACHE).map((n) => caches.delete(n))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Rede primeiro (pega atualizações); sem internet, usa a cópia guardada.
  e.respondWith(fetch(e.request).then((resposta) => {
    if (resposta.ok) {
      const copia = resposta.clone();
      caches.open(VERSAO_CACHE).then((c) => c.put(e.request, copia));
    }
    return resposta;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('index.html'))));
});
