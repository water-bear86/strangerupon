# StrangerUpon

[Swap a website](https://strangerupon.online/) · [@strangerupon on X](https://x.com/strangerupon)

Leave a website for the next stranger. Get one from the stranger before you.

![Two strangers exchanging a paper plane above the StrangerUpon wordmark](brand/x-banner.png)

## How it works

No account is needed. Paste a public HTTPS link. Once it passes review, StrangerUpon shows the last stranger’s hostname and an untrusted-site warning. The destination opens in a separate tab only after you choose it, without an opener or referrer. Your link waits for the next person. Return to the StrangerUpon tab to vote on the site you received or report an unsafe link.

After either vote, choose **Take me somewhere else →** for a site another stranger liked. Each new pick gets its own vote. You can keep exploring while your submission waits. To make another direct swap, choose **Swap another link** once another visitor has taken yours.

Each swap gives you one vote. A thumbs up adds one point to the hostname’s score, and a thumbs down subtracts one. The score appears after you vote. Switching sides changes it by two points. Reporting a site removes your vote, keeps that exact URL away from your browser and opens a 30-day review request. Scores never change the order of swaps.

The browser shows your latest handoff for up to 24 hours. After that, its voting receipt expires.

Use **I think I found a problem** on the homepage to send the team a private message about StrangerUpon. No account or swap is required. The form does not attach your visitor ID, ad attribution or swap details. Use **Report this site** after a swap to stop receiving a specific unsafe link and place it in the review queue.

There’s one waiting link. A Postgres transaction exchanges it only if the review still applies to the current link. If two people submit at once, the second swap checks the new link. Retrying a completed request returns its original destination for up to a day unless you reported it or a trusted review quarantined it.

A random browser ID helps prevent you from getting your own link back. The server stores a hash of that ID. Clearing browser storage resets it. The first swap starts with a handpicked site, and a reviewed backup can replace a globally quarantined or unavailable link.

The collection stores signed totals by link digest, with the public URL retained while its balance is positive. It contains no visitor IDs. Both the URL and hostname must have a positive score to be recommended. Your pending reports suppress the exact link only for your browser; an independently trusted quarantine suppresses it globally for a limited period. Recommendations skip the waiting link and use the last 24 hours of receipts to avoid recently seen hosts and hosts submitted since this feature launched. Each tap checks up to two candidates within one 40-second budget. A retry recovers the same outstanding pick. Discoveries never advance the queue or send X swap conversions.

## Run the tests

Use Node.js 22.14 or later and npm.

```sh
npm ci
npm run build
npm test
```

The build checks JavaScript syntax. The tests run offline with PGlite, the actual SQL migrations and simulated network responses. They need no API keys.

## Run your own instance

1. Create a separate Netlify project with [Netlify Database](https://docs.netlify.com/build/data-and-storage/netlify-database/). Link your checkout to it with `npx netlify-cli link`.
2. Set `OPENROUTER_API_KEY` for the functions in Netlify. Keep it out of the browser, Git and untrusted previews. The key needs access to both [Jev 1.14](https://openrouter.ai/typesafe/jev-1.14) and GPT-4.1 mini. Enable [Netlify Forms detection](https://docs.netlify.com/manage/forms/setup/) before deploying. Read general feedback in the project's Forms tab under `problem`.
3. For local testing, supply a development key in your shell and run `npx netlify-cli dev`. With the local database running, use `npx netlify-cli database migrations apply` in another terminal to initialize the local schema.
4. Check the linked project with `npx netlify-cli status`. Install dependencies for the Netlify function’s Linux architecture so the deployment includes the correct [Sharp binaries](https://sharp.pixelplumbing.com/install/#aws-lambda). For a manual Linux x64 deployment from macOS, run `npm ci --os=linux --cpu=x64 --libc=glibc --include=optional` in a separate deployment checkout before `npx netlify-cli deploy --prod`. Netlify applies the migration during deployment. The publish directory is `public/`.

## What gets reviewed

Only submit links you’re comfortable sharing with strangers. The server checks the hostname with [Cloudflare for Families](https://developers.cloudflare.com/1.1.1.1/setup/), checks each redirect and collects one sample of the page. Each page that clears the local filters can use up to two billed OpenRouter requests within one nine-second model timeout.

1. [Jev 1.14](https://openrouter.ai/docs/guides/community/multimodal-decisions) checks for device and account threats such as phishing, fake updates and malicious downloads. It sees the final URL, excerpts, media descriptions, any sampled images and simple indicators of password fields, download links and installers. The server does not submit forms or run the page's code.
2. Only after Jev clears the page, GPT-4.1 mini reviews the same page content for suitability for a 13-year-old and applies the exchange rules on promotions and access restrictions. A public gallery with optional merchandise can qualify even when its separate store does not.

With fewer than 12 characters of body text, the server also fetches one foreground image or, if none is present, the HTML body background. The same HTTPS, domain, public IP and redirect checks apply to the image. Downloads are limited to 1 MiB each. Both checks reuse JPEG thumbnails up to 512 pixels across. Animated GIFs and WebP images contribute up to three frames from the start, middle and end. The original file and its metadata stay out of both requests.

Both checks must pass. Unsafe pages and pages with too little evidence receive different messages. A provider failure or invalid response stops the swap and asks the visitor to retry. The server rechecks links that have waited more than five minutes. The submission, rechecks, backups and retries share a 40-second review budget. An unsuccessful review leaves the waiting link in place. If every backup for a globally quarantined link is unavailable, an approved submission replaces it without handing either link to that visitor.

Sampling can miss other images, animation frames, video, JavaScript-rendered content and sites that change after review. For that reason, review is advisory: every handoff requires an explicit choice from an untrusted-destination warning and opens in a separate, isolated tab. A report suppresses the exact URL for its reporter while it awaits independent review.

## Source guide

| Path | Purpose |
| --- | --- |
| `public/` | Browser interface, artwork and swap form |
| `netlify/functions/swap.mjs` | Handles swaps and reports |
| `netlify/functions/vote.mjs` | Records a vote and returns the hostname’s net score |
| `netlify/functions/elsewhere.mjs` | Offers another reviewed pick after a vote |
| `receipt-request.mjs` | Checks requests and hashes browser IDs |
| `exchange.mjs` | Applies domain rules and coordinates exchanges |
| `moderation.mjs` | Retrieves and reviews public pages |
| `visual.mjs` | Validates raster images and samples bounded animation frames |
| `netlify/database/migrations/` | Postgres tables and atomic swap function |
| `test/` | Moderation, retry, reporting and concurrency tests |
| `brand/` | Transparent logo and X header |

The popular-domain filter uses the first 500 domains in the December 12, 2026 [Tranco ranking](https://tranco-list.eu/), including their subdomains. To refresh it, replace `top500.json` with the first 500 domain names from the [daily CSV](https://tranco-list.eu/top-1m.csv.zip), update the date in `exchange.mjs`, and run the tests.

Footer icons come from [Simple Icons](https://github.com/simple-icons/simple-icons/tree/13.21.0). X and GitHub are trademarks of their respective owners.

## Donate

If you found this to be useful, consider donating by sending magic internet monies to:

```text
sol: 8qjvgQJL4jkqL3fWrREc95t1aHQengJsjh2UjQ7QpjX2
evm: 0xa2c0abd1a1fcb5aee12f80651ae7f646371a66ed
```
