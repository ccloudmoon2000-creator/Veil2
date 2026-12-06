# VEIL2

Proxy web para Cloudflare Pages (Pages Functions), design liquid glass.

## Estrutura
- `public/index.html` página inicial
- `public/veil.js` script injetado nas páginas proxificadas
- `public/_routes.json` só `/` , `/index.html` e `/veil.js` são servidos como estáticos
- `functions/_middleware.js` o proxy (`/p/https://site.com/...`)
- `wrangler.toml`

## Deploy
    npm i -g wrangler        # ou: npx wrangler ...
    wrangler login
    wrangler pages deploy public --project-name veil2

Corra o comando na raiz do projeto (a pasta `functions/` tem de estar ao lado de `public/`).

## Teste local
    wrangler pages dev public
