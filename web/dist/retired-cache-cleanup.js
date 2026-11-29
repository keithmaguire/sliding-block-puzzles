self.addEventListener('activate', event => {
  event.waitUntil(Promise.all(["sliding-puzzle-resource-cache-v2","puzzle-index-cache-v2","wasm-cache","puzzle-cache-v2"].map(name => caches.delete(name))));
});
