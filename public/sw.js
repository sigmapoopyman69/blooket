importScripts("./controller/controller.sw.js");

const PROXY_PREFIX = new URL("./~/sj/", self.location.href).pathname;
self.addEventListener("fetch", event => {
  const pathname = new URL(event.request.url).pathname;
  if (pathname.startsWith(PROXY_PREFIX) || $scramjetController.shouldRoute(event)) {
    event.respondWith($scramjetController.route(event));
  }
});
self.addEventListener("message", event => {
  if (event.data?.type === "autumn-claim-clients") {
    event.waitUntil(self.clients.claim());
  }
});
self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
