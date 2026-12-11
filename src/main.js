const BASE = "/blooket/";
const BACKEND = "https://autumn.wisp.uno";
const TARGET = "https://play.blooket.com/play";

const statusEl = document.getElementById("status");
const iframe = document.getElementById("game");

function status(message) {
  statusEl.textContent = message;
  statusEl.hidden = !message;
}

function encode(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return "a1_" + btoa(binary).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/g, "");
}
function decode(value) {
  if (!value?.startsWith("a1_")) return value;
  const raw = value.slice(3).replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(raw + "=".repeat((4 - raw.length % 4) % 4));
  return new TextDecoder().decode(Uint8Array.from(binary, c => c.charCodeAt(0)));
}

async function getTicket(ticketUrl) {
  const response = await fetch(ticketUrl, {
    method: "POST", cache: "no-store", credentials: "omit"
  });
  const data = await response.json();
  if (!response.ok || !data.ticket) throw new Error(data.error || "Autumn did not issue a proxy ticket.");
  return data.ticket;
}

async function waitForControl(registration) {
  const expected = new URL(BASE + "sw.js", location.href).href;
  if (navigator.serviceWorker.controller?.scriptURL === expected) return navigator.serviceWorker.controller;
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      navigator.serviceWorker.removeEventListener("controllerchange", check);
      reject(new Error("Autumn proxy service worker did not take control."));
    }, 15000);
    const check = () => {
      const active = registration.active;
      if (navigator.serviceWorker.controller?.scriptURL === expected) {
        clearTimeout(timeout);
        navigator.serviceWorker.removeEventListener("controllerchange", check);
        resolve();
      } else if (active?.state === "activated") {
        try { active.postMessage({ type: "autumn-claim-clients" }); } catch {}
      }
    };
    navigator.serviceWorker.addEventListener("controllerchange", check);
    registration.addEventListener("updatefound", check);
    check();
  });
  return navigator.serviceWorker.controller;
}

async function start() {
  try {
    if (!("serviceWorker" in navigator)) throw new Error("This browser does not support service workers.");
    status("Starting Autumn proxy…");
    const registration = await navigator.serviceWorker.register(BASE + "sw.js", {
      scope: BASE, updateViaCache: "none"
    });
    const serviceworker = await waitForControl(registration);

    const configResponse = await fetch(BACKEND + "/blooket/config", { cache: "no-store" });
    if (!configResponse.ok) throw new Error("Autumn Blooket configuration endpoint returned HTTP " + configResponse.status);
    const config = await configResponse.json();
    if (!config.ticketUrl || !config.wispUrl) throw new Error("Autumn returned an incomplete Blooket configuration.");

    const loadScript = src => new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Could not load " + src));
      document.head.appendChild(script);
    });
    await loadScript(BASE + "scram/scramjet.js");
    await loadScript(BASE + "controller/controller.api.js");
    await loadScript(BASE + "utils/scramjet-utils.js");

    const { default: LibcurlClient } = await import(BASE + "libcurl/index.mjs");
    status("Authenticating with Autumn…");
    const authTicket = await getTicket(config.ticketUrl);
    const wisp = new URL(config.wispUrl);
    wisp.searchParams.set("ticket", authTicket);
    const transport = new LibcurlClient({ wisp: wisp.toString() + "&/" });

    const API = window.$scramjetController;
    if (!API?.Controller) throw new Error("Scramjet controller failed to load.");

    const userScript = await fetch(BASE + "custom-script.js", { cache: "no-store" }).then(response => {
      if (!response.ok) throw new Error("Could not load custom-script.js");
      return response.text();
    });

    class UserScriptPlugin extends API.ManagedPlugin {
      constructor() { super("blooket-user-script", []); }
      install(scramjetFrame) {
        super.install(scramjetFrame);
        this.tap(scramjetFrame.hooks.init.pre, context => {
          if (!context.isTopLevel || !userScript.trim()) return;

          let host = "";
          try {
            host = new URL(context.client?.url?.href || context.window.location.href).hostname;
          } catch {}
          if (host !== "play.blooket.com" && !host.endsWith(".blooket.com")) return;

          // Indirect eval through the proxied window executes against that document's
          // global object, rather than inside Autumn's parent page or this plugin.
          // This is the closest page-context equivalent to entering code in DevTools.
          try {
            const pageWindow = context.window;
            const pageEval = pageWindow.eval;
            if (typeof pageEval !== "function") {
              throw new Error("The proxied page does not expose its global eval function.");
            }
            pageEval.call(
              pageWindow,
              userScript + "\n//# sourceURL=autumn-custom-script.js"
            );
            console.info("[Blooket] Custom script evaluated in proxied page context.");
          } catch (error) {
            console.error("[Blooket] Custom script could not run in the proxied page context:", error);
          }
        });
      }
    }

    const controller = new API.Controller({
      serviceworker,
      transport,
      config: {
        prefix: BASE + "~/sj/",
        codec: { encode, decode },
        scramjetPath: BASE + "scram/scramjet.js",
        wasmPath: BASE + "scram/scramjet.wasm",
        injectPath: BASE + "controller/controller.inject.js"
      }
    });
    await controller.wait();

    const frame = controller.createFrame(iframe, { plugins: [new UserScriptPlugin()] });
    frame.go(TARGET);

    const routed = new URL(iframe.src, location.href);
    if (routed.origin !== location.origin || !routed.pathname.startsWith(new URL(frame.prefix, location.href).pathname)) {
      throw new Error("Blooket was not routed through Autumn.");
    }

    const ping = () => {
      try { (navigator.serviceWorker.controller || serviceworker)?.postMessage("keepalive"); } catch {}
    };
    ping();
    setInterval(ping, 15000);
    status("");
  } catch (error) {
    console.error("[Blooket] Startup failed:", error);
    status("Could not open Blooket: " + (error?.message || error));
  }
}

start();
