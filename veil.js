// VEIL2 - corre dentro de cada página proxificada.
(() => {
  if (window.__veilLoaded) return;
  window.__veilLoaded = true;

  const P = "/p/";
  const fix = (t) => t.replace(/^(https?|wss?):\/+/i, "$1://");

  const realUrl = () =>
    location.pathname.startsWith(P)
      ? fix(location.pathname.slice(3) + location.search + location.hash)
      : (window.__VEIL && window.__VEIL.base) || "";

  const SKIP = /^(data|blob|javascript|mailto|tel|about):/i;

  function toProxy(u, base) {
    if (u == null) return u;
    const s = String(u);
    if (!s || s[0] === "#" || SKIP.test(s)) return s;
    if (s.startsWith(P) || s.startsWith(location.origin + P)) return s;
    let abs;
    try { abs = new URL(s, base || realUrl()); } catch { return s; }
    if (abs.protocol === "ws:" || abs.protocol === "wss:") {
      return (location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + P + abs.href;
    }
    return P + abs.href;
  }

  // fetch
  const _fetch = window.fetch;
  window.fetch = function (input, init) {
    if (typeof input === "string" || input instanceof URL) input = toProxy(input);
    return _fetch.call(this, input, init);
  };

  // XMLHttpRequest
  const _open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    return _open.call(this, method, toProxy(url), ...rest);
  };

  // WebSocket
  const _WS = window.WebSocket;
  window.WebSocket = function (url, protocols) {
    return protocols === undefined ? new _WS(toProxy(url)) : new _WS(toProxy(url), protocols);
  };
  window.WebSocket.prototype = _WS.prototype;
  for (const k of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) window.WebSocket[k] = _WS[k];

  // EventSource, sendBeacon, window.open
  if (window.EventSource) {
    const _ES = window.EventSource;
    window.EventSource = function (url, opts) { return new _ES(toProxy(url), opts); };
    window.EventSource.prototype = _ES.prototype;
  }
  if (navigator.sendBeacon) {
    const _sb = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => _sb(toProxy(url), data);
  }
  const _wopen = window.open;
  window.open = function (url, ...rest) { return _wopen.call(this, url ? toProxy(url) : url, ...rest); };

  // history
  for (const m of ["pushState", "replaceState"]) {
    const orig = history[m];
    history[m] = function (state, title, url) {
      return orig.call(this, state, title, url == null ? url : toProxy(url));
    };
  }

  // Atributos definidos por JavaScript
  const ATTRS = { src: 1, href: 1, action: 1, data: 1, poster: 1, formaction: 1 };
  const _setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (ATTRS[String(name).toLowerCase()]) value = toProxy(value);
    return _setAttr.call(this, name, value);
  };

  const hook = (proto, prop) => {
    const d = Object.getOwnPropertyDescriptor(proto, prop);
    if (!d || !d.set) return;
    Object.defineProperty(proto, prop, { ...d, set(v) { d.set.call(this, toProxy(v)); } });
  };
  [
    [HTMLScriptElement, "src"], [HTMLImageElement, "src"], [HTMLIFrameElement, "src"],
    [HTMLLinkElement, "href"], [HTMLAnchorElement, "href"], [HTMLFormElement, "action"],
    [HTMLSourceElement, "src"], [HTMLMediaElement, "src"], [HTMLEmbedElement, "src"],
  ].forEach(([c, p]) => hook(c.prototype, p));

  // Nós inseridos depois do carregamento
  const fixNode = (el) => {
    if (el.nodeType !== 1) return;
    const nodes = [el, ...el.querySelectorAll("[src],[href],[action],[poster]")];
    for (const n of nodes) {
      for (const a of ["src", "href", "action", "poster"]) {
        const v = n.getAttribute && n.getAttribute(a);
        if (v && !v.startsWith(P) && !SKIP.test(v) && v[0] !== "#") _setAttr.call(n, a, toProxy(v));
      }
    }
  };
  new MutationObserver((muts) => muts.forEach((m) => m.addedNodes.forEach(fixNode))).observe(
    document, { childList: true, subtree: true }
  );

  // Cookies: presos a /p/<origem>/ como na resposta do servidor
  const cd = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  if (cd) {
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get() { return cd.get.call(document); },
      set(v) {
        let origin;
        try { origin = new URL(realUrl()).origin; } catch { return; }
        const parts = String(v).split(";").map((s) => s.trim())
          .filter((p, i) => i === 0 || !/^(domain|path|samesite|secure|partitioned)\b/i.test(p));
        parts.push("Path=" + P + origin + "/", "Secure", "SameSite=Lax");
        cd.set.call(document, parts.join("; "));
      },
    });
  }

  // postMessage entre iframes (ex.: widgets de CAPTCHA): a origem de destino e a
  // origem lida por quem recebe passam a ser as do site real, não as do proxy.
  const _pm = window.postMessage;
  window.postMessage = function (msg, target, transfer) {
    if (typeof target === "string" && target !== "/") target = "*";
    else if (target && typeof target === "object") target = { ...target, targetOrigin: "*" };
    return _pm.call(this, msg, target, transfer);
  };

  const od = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "origin");
  if (od && od.get) {
    Object.defineProperty(MessageEvent.prototype, "origin", {
      configurable: true,
      get() {
        const o = od.get.call(this);
        if (o !== location.origin) return o;
        try {
          const s = this.source;
          if (s && s.location && s.location.pathname.startsWith(P)) {
            return new URL(fix(s.location.pathname.slice(3) + s.location.search)).origin;
          }
        } catch {}
        try { return new URL(realUrl()).origin; } catch { return o; }
      },
    });
  }
})();
