// VEIL2 - proxy web para Cloudflare Pages Functions.
// Formato do endereço: /p/https://site.com/caminho?x=1

const DROP_REQ = [
  "cf-connecting-ip", "cf-ray", "cf-visitor", "cf-ipcountry", "cf-worker",
  "cf-ew-via", "cdn-loop", "x-forwarded-for", "x-forwarded-proto", "x-real-ip",
  "host", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest", "sec-fetch-user",
];

const DROP_RES = [
  "content-security-policy", "content-security-policy-report-only", "x-frame-options",
  "strict-transport-security", "cross-origin-opener-policy", "cross-origin-embedder-policy",
  "cross-origin-resource-policy", "permissions-policy", "report-to", "nel",
  "clear-site-data", "alt-svc",
];

const URL_ATTRS = ["href", "src", "srcset", "data-src", "action", "poster", "formaction", "data"];

function text(msg, status) {
  return new Response(msg, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
}

// /p/https:/site.com é normalizado para https://site.com (alguns proxies colapsam "//")
function parseTarget(url) {
  const t = (url.pathname.slice(3) + url.search).replace(/^(https?|wss?):\/+/i, "$1://");
  try {
    const u = new URL(t);
    return /^(https?|wss?):$/.test(u.protocol) ? u : null;
  } catch {
    return null;
  }
}

function px(value, base) {
  if (value == null) return value;
  const s = value.trim();
  if (!s || s[0] === "#" || /^(data|blob|javascript|mailto|tel|about):/i.test(s)) return value;
  try {
    return "/p/" + new URL(s, base).href;
  } catch {
    return value;
  }
}

function pxSrcset(value, base) {
  return value
    .split(",")
    .map((part) => {
      const t = part.trim();
      if (!t) return t;
      const i = t.search(/\s/);
      return i < 0 ? px(t, base) : px(t.slice(0, i), base) + t.slice(i);
    })
    .join(", ");
}

function rewriteCss(css, base) {
  return css
    .replace(/url\(\s*(['"]?)(.*?)\1\s*\)/gi, (m, q, u) => `url(${q}${px(u, base)}${q})`)
    .replace(/@import\s+(['"])(.*?)\1/gi, (m, q, u) => `@import ${q}${px(u, base)}${q}`);
}

// Os cookies do site ficam presos ao caminho /p/<origem>/ para sites diferentes não se misturarem.
function rewriteCookie(cookie, origin) {
  const parts = cookie.split(";").map((s) => s.trim());
  const kept = parts.filter((p, i) => i === 0 || !/^(domain|path|samesite|secure|partitioned)\b/i.test(p));
  kept.push("Path=/p/" + origin + "/", "Secure", "SameSite=Lax");
  return kept.join("; ");
}

function realReferer(ref, proxyOrigin) {
  if (!ref) return null;
  try {
    const r = new URL(ref);
    if (r.origin === proxyOrigin && r.pathname.startsWith("/p/")) {
      const t = parseTarget(r);
      return t ? t.href : null;
    }
  } catch {}
  return null;
}

function buildRewriter(target) {
  const base = target.href;
  const inject =
    `<script>window.__VEIL=${JSON.stringify({ base }).replace(/</g, "\\u003c")};</script>` +
    `<script src="/veil.js"></script>`;

  return new HTMLRewriter()
    .on("head", { element(el) { el.prepend(inject, { html: true }); } })
    .on("base", { element(el) { el.remove(); } })
    .on("meta[http-equiv]", {
      element(el) {
        const he = (el.getAttribute("http-equiv") || "").toLowerCase();
        if (he === "content-security-policy") return el.remove();
        if (he === "refresh") {
          const c = el.getAttribute("content") || "";
          el.setAttribute(
            "content",
            c.replace(/(url\s*=\s*)(['"]?)([^'"]+)\2/i, (m, a, q, u) => a + q + px(u, base) + q)
          );
        }
      },
    })
    .on("[href],[src],[srcset],[data-src],[action],[poster],[formaction],object[data]", {
      element(el) {
        for (const a of URL_ATTRS) {
          const v = el.getAttribute(a);
          if (v == null) continue;
          el.setAttribute(a, a === "srcset" ? pxSrcset(v, base) : px(v, base));
        }
        el.removeAttribute("integrity");
        el.removeAttribute("nonce");
      },
    })
    .on("[style]", {
      element(el) {
        const v = el.getAttribute("style");
        if (v && v.includes("url(")) el.setAttribute("style", rewriteCss(v, base));
      },
    });
}

// Pedidos que escaparam do prefixo /p/ (ex.: "/api/x" montado por JavaScript):
// descobre o site pelo Referer ou pelo cookie veil_base e redireciona (307 mantém método e corpo).
function handleStray(request, url, next) {
  let origin = null;
  const rt = realReferer(request.headers.get("referer"), url.origin);
  if (rt) origin = new URL(rt).origin;
  if (!origin) {
    const m = /(?:^|;\s*)veil_base=([^;]+)/.exec(request.headers.get("cookie") || "");
    if (m) origin = decodeURIComponent(m[1]);
  }
  if (!origin) return next();
  return new Response(null, {
    status: 307,
    headers: { location: "/p/" + origin + url.pathname + url.search },
  });
}

export async function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/p/")) return handleStray(request, url, next);

  const target = parseTarget(url);
  if (!target) return text("URL inválida. Use /p/https://site.com", 400);

  const isWs = (request.headers.get("upgrade") || "").toLowerCase() === "websocket";

  // Cabeçalhos de saída: remove os da Cloudflare e reescreve Origin e Referer.
  const h = new Headers(request.headers);
  for (const k of DROP_REQ) h.delete(k);

  if (request.headers.get("origin") || !["GET", "HEAD"].includes(request.method)) {
    h.set("origin", target.origin);
  }
  h.set("referer", realReferer(request.headers.get("referer"), url.origin) || target.origin + "/");

  const ck = h.get("cookie");
  if (ck) {
    const c = ck.split(/;\s*/).filter((x) => !x.startsWith("veil_base=")).join("; ");
    if (c) h.set("cookie", c);
    else h.delete("cookie");
  }

  const upstream = new URL(target.href);
  if (isWs) upstream.protocol = target.protocol === "wss:" ? "https:" : "http:";

  let res;
  try {
    res = await fetch(upstream.href, {
      method: request.method,
      headers: h,
      body: ["GET", "HEAD"].includes(request.method) || isWs ? undefined : request.body,
      redirect: "manual",
    });
  } catch (e) {
    return text("Falha ao contactar " + target.origin + ": " + (e && e.message), 502);
  }

  if (isWs || res.status === 101) return res;

  const rh = new Headers(res.headers);
  for (const k of DROP_RES) rh.delete(k);

  rh.delete("set-cookie");
  for (const c of res.headers.getSetCookie()) rh.append("set-cookie", rewriteCookie(c, target.origin));

  const loc = rh.get("location");
  if (loc) {
    try { rh.set("location", "/p/" + new URL(loc, target).href); } catch {}
  }

  const type = (rh.get("content-type") || "").toLowerCase();
  const init = { status: res.status, statusText: res.statusText };

  if (type.includes("text/html")) {
    rh.delete("content-length");
    rh.delete("content-encoding");
    rh.append("set-cookie", `veil_base=${encodeURIComponent(target.origin)}; Path=/; Secure; SameSite=Lax`);
    const out = buildRewriter(target).transform(res);
    return new Response(out.body, { ...init, headers: rh });
  }

  if (type.includes("text/css")) {
    rh.delete("content-length");
    rh.delete("content-encoding");
    return new Response(rewriteCss(await res.text(), target.href), { ...init, headers: rh });
  }

  return new Response(res.body, { ...init, headers: rh });
}
