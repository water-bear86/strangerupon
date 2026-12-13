# StrangerUpon

[Swap a website](https://strangerupon.online/) · [@strangerupon on X](https://x.com/strangerupon)

Leave a website for the next stranger. Get one from the stranger before you.

![Two strangers exchanging a paper plane above the StrangerUpon wordmark](brand/x-banner.png)

## How it works

Paste a public HTTPS link. Once it passes review, your tab opens the site the last stranger left. Your link waits for the next person. Use Back to report the site you received.

There’s one waiting link. A Postgres transaction exchanges it only if the review still applies to the current link. If two people submit at once, the second swap checks the new link. Retrying a completed request returns its original destination for up to a day unless someone has reported it.

A random browser ID helps prevent you from getting your own link back. The server stores a hash of that ID. Clearing browser storage resets it. The first swap starts with a handpicked site, and a reviewed backup can replace a reported or unavailable link.

## Run the tests

Use Node.js 22.14 or later and npm.

```sh
npm ci
npm run build
npm test
```

The build checks JavaScript syntax. The tests run offline with PGlite, the actual SQL migration and simulated network responses. They need no API keys.

## Run your own instance

1. Create a separate Netlify project with [Netlify Database](https://docs.netlify.com/build/data-and-storage/netlify-database/). Link your checkout to it with `npx netlify-cli link`.
2. Set `OPENROUTER_API_KEY` for the function in Netlify. Keep it out of the browser, Git and untrusted previews. Each live review uses [OpenRouter](https://openrouter.ai/).
3. For local testing, supply a development key in your shell and run `npx netlify-cli dev`. With the local database running, use `npx netlify-cli database migrations apply` in another terminal to initialize the local schema.
4. Check the linked project with `npx netlify-cli status` before publishing with `npx netlify-cli deploy --prod`. Netlify applies the migration during deployment. The publish directory is `public/`.

## What gets reviewed

Only submit links you’re comfortable sharing with strangers. The server checks the hostname with [Cloudflare for Families](https://developers.cloudflare.com/1.1.1.1/setup/), checks each redirect, and sends the URL, page excerpts and media descriptions to the model. It rejects adult, abusive, deceptive and unreviewable pages. It rechecks links that have waited more than five minutes.

These checks can miss content, especially images, video, JavaScript-rendered pages and sites that change after review. A report quarantines the exact URL.

## Source guide

| Path | Purpose |
| --- | --- |
| `public/` | Browser interface, artwork and swap form |
| `netlify/functions/swap.mjs` | Handles swaps and reports |
| `exchange.mjs` | Applies domain rules and coordinates exchanges |
| `moderation.mjs` | Retrieves and reviews public pages |
| `netlify/database/migrations/` | Postgres tables and atomic swap function |
| `test/` | Moderation, retry, reporting and concurrency tests |
| `brand/` | Transparent logo and X header |

The popular-domain filter uses the first 500 domains in the December 12, 2026 [Tranco ranking](https://tranco-list.eu/), including their subdomains. To refresh it, replace `top500.json` with the first 500 domain names from the [daily CSV](https://tranco-list.eu/top-1m.csv.zip), update the date in `exchange.mjs`, and run the tests.

Footer icons come from [Simple Icons](https://github.com/simple-icons/simple-icons/tree/13.21.0). X and GitHub are trademarks of their respective owners.

## Donate

If you found this to be useful, consider donating by sending magic internet monies to:

```text
sol: 79TNuyFNZWhDeFF1RUNA5Xk9Pccvb7xPYqLukBxCeWbb
evm: 0xa2c0abd1a1fcb5aee12f80651ae7f646371a66ed
```
