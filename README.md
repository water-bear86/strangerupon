# StrangerLinks

[Swap a website](https://strangerlinks.online/) · [@strangerupon on X](https://x.com/strangerupon)

Leave a website for the next stranger. Discover one a stranger left for you.

![Two strangers exchanging a paper plane above the StrangerLinks wordmark](brand/x-banner.png)

## How it works

Use **Appearance** to switch between Mac OS 9 Platinum (the default), Windows XP and Original. The choice stays in this browser. Closing the desktop window hides it. Select the StrangerLinks desktop icon to reopen it. The Mac Trash can clear an unsent address without affecting your votes or handoffs.

No account is needed. Paste a public HTTPS link. Once it passes review, your link joins the queue and you see the hostname of the oldest eligible site another stranger left. **Treat each pick as untrusted.** Sites can change after review. No pick loads in your browser until you choose to open it. Choose **Stay on StrangerLinks** to dismiss the warning and **Recover my swap** in the original tab to see it again.

On supported desktops, selecting the URL field pins the vote controls and returns focus to the field. **Pin Vote Controls?** is checked by default. Uncheck it to close the window and remember that choice in this browser. Open a pick in a new tab from either the warning or the pinned controls. The new tab gets no opener or referrer.

Vote and choose **Take me somewhere else** for another pick. Check the address each time. **Return** brings you back to StrangerLinks. If you’ve closed the controls, voting or requesting another pick can pin them again. Selecting your current vote again also reopens the controls without counting it twice.

On phones, **Keep vote controls on screen** is on by default in the browser and the installed app. Choose **Open with vote controls** to use the sandboxed viewer. Vote in the top bar and choose **Take me somewhere else** to continue. Tap the flag to report a pick, or × to close it.

Some sites block embedding or need features the viewer restricts, such as forms or browser storage. If the current review sees a restrictive framing policy, or you’ve turned off the viewer, only the new-tab option is offered. For blank or incomplete pages, tap **Open site** to open the original pick separately. Switch back to StrangerLinks to vote.

Swaps and votes need an internet connection. The service worker provides an offline retry page and never caches requests.

[Watch the how-to videos](https://strangerlinks.online/#how-to) for short, silent walkthroughs with written instructions. The clips use demo swaps, real destination pages and emulated phone layouts. They load only when selected.

After either vote, choose **Swap another link** immediately or **Take me somewhere else →** for a site another stranger liked. Each new pick gets its own vote. Reporting an unsafe site also clears that swap.

Each swap gives you one vote. A thumbs up adds one point to the hostname’s score, and a thumbs down subtracts one. The score appears after you vote. Switching sides changes it by two points. Reporting a site removes your vote and quarantines that exact URL. Scores never change the order of swaps.

The browser shows your latest handoff for up to 24 hours. After that, its voting receipt expires.

Use **Feedback** (or **I think I found a problem** in Original) to send the owner a private message about StrangerLinks. No account or swap is required. The form leaves out your visitor ID, ad attribution and swap details. Use **Report this site** after a swap to block that specific link. Choose a reason without reopening the site or sharing files.

Both forms go to the owner’s private queue. No sign-in is required. When Discord follow-up is available, check **I’d like to hear back on Discord** if you want a reply. Copy your private ticket number before closing. After Discord verification, use **/claim** in **#ticket-claims** within seven days. Enter the number only in the command’s **number** field. Anyone with the number can claim it first. Claiming shares your Discord username and ID with the owner so they can send you a DM. The report stays out of Discord.

The existing waiting slot holds the newest submission. Earlier links keep their original order and review times. If only your own links are waiting, the server checks up to two community picks and can fall back to a handpicked site, with at most three alternate reviews per attempt. Earlier submissions stay available to other visitors.

A Postgres transaction checks the queue revision, the visitor’s outstanding vote, duplicates, reports and pick eligibility before recording the handoff. A concurrent change triggers a fresh selection. Retrying a completed request returns its original destination for up to a day unless someone has reported it.

A random browser ID helps prevent you from getting your own link back. The server stores a hash of that ID. Clearing browser storage resets it. The first swap starts with a handpicked site, and a reviewed backup can replace a reported or unavailable link.

The collection stores signed totals by link digest, with the public URL retained while its balance is positive. It contains no visitor IDs. Both the URL and hostname must have a positive score to be recommended. Reports block the exact link. Recommendations skip all queued links and use the last 24 hours of receipts to avoid recently seen or submitted hosts. Each tap on **Take me somewhere else** checks up to two candidates within one 40-second budget. A retry recovers the same outstanding pick. Discoveries never advance the queue or send X swap conversions.

## First Find rewards

When a new site passes review and enters the swap queue, its contributor gets a brief confetti burst and a square **First Find** card. They can use **Share card** on browsers that support sharing files, or **Save PNG** and post the image manually. The card contains the reviewed hostname and StrangerLinks branding, not the submitted URL, a receipt, or a visitor ID. It never posts automatically. Reduced-motion visitors still get the card.

The share card reads “FIRST FIND”, “Website number: N” and “strangerlinks.online”. The server issues a number only when it records a new reward; recovery reuses that number. The reward is one per reviewed hostname (bare and `www` count as one), not one per URL. The new migration seeds the history from records still available at rollout and stores only hostname hashes going forward. Sites with no surviving historical record cannot be backfilled. A lost handoff response can recover the same card from its original receipt, without issuing another reward or triggering confetti again. Apply the database migration with the usual Netlify deployment before serving the updated swap function.

## Mobile and desktop navigation

- Desktop: select or click the address field to pin controls in browsers that support Document Picture-in-Picture. **Swap & open** opens a reviewed pick in a separate tab without embedding it. The floating panel provides voting, next pick, and a return to reporting. If a browser blocks the tab, the site offers one explicit Open site action.
- Mobile web: the pick opens in the current tab once the voting receipt is stored. Back restores the receipt.
- Native: run `npm ci && npm run sync` inside `mobile/`. Open the iOS project in Xcode or the Android project in Android Studio. The bundled UI uses a separate OS browser surface (Done/Back returns to the receipt), and the native share sheet shares the generated card. Store or TestFlight distribution requires a signing team, device validation, and a store listing; it is not part of the Netlify deployment. No production secrets are bundled.

## Domain migration

The public name is StrangerLinks and the canonical address is https://strangerlinks.online/. Keep the existing Netlify project and production database. The edge function in `netlify/edge-functions/canonical-host.js` permanently redirects public GET/HEAD requests from the old domains, preserving paths and query strings. It does not redirect API requests, POST bodies, the old service worker, or the stylesheet needed by the private queue. Previews and unrelated hostnames pass through.

The owner queue stays at https://strangerupon.online/queue/ so already registered security keys continue to work with the original relying-party ID. Opening `/queue/` on the new domain redirects temporarily to that private queue. Keep the old domain attached and renewed, with TLS. Do not replace its Netlify hostname with a registrar-level forwarding service. The original Keychain service name, launcher origin, API origins, Discord interactions endpoint and notification queue links remain valid. No credential, database or application secret changes are required.

The X handle and GitHub repository keep their existing working URLs. The original logo asset paths remain as compatibility copies of the updated artwork. Browser storage keys stay unchanged; browser storage itself is origin-scoped, so old-domain votes and visitor IDs do not transfer automatically. Existing how-to recordings show the prior branding; their instructions and links remain usable.

## Run the tests

Use Node.js 22.14 or later and npm.

```sh
npm ci
npm run build
npm test
```

The build checks JavaScript syntax. The tests run offline with PGlite, the actual SQL migrations and simulated network responses. They need no API keys.

With Google Chrome installed, `npm run test:browser` checks the JavaScript rendering fixtures and the desktop and mobile appearance controls. The tests use local fixtures and simulated API responses.

## Run your own instance

1. Create a separate Netlify project with [Netlify Database](https://docs.netlify.com/build/data-and-storage/netlify-database/). Link your checkout to it with `npx netlify-cli link`.
2. Set `OPENROUTER_API_KEY` for the functions in Netlify. Keep it out of the browser, Git and untrusted previews. The key needs access to both [Jev 1.14](https://openrouter.ai/typesafe/jev-1.14) and GPT-4.1 mini. Configure the private queue before inviting reports. Discord is optional.
3. For local testing, supply a development key in your shell and run `npx netlify-cli dev`. With the local database running, use `npx netlify-cli database migrations apply` in another terminal to initialize the local schema.
4. Check the linked project with `npx netlify-cli status`. Install dependencies for the Netlify function’s Linux architecture so the deployment includes the correct [Sharp binaries](https://sharp.pixelplumbing.com/install/#aws-lambda). For a manual Linux x64 deployment from macOS, run `npm ci --os=linux --cpu=x64 --libc=glibc --include=optional` in a separate deployment checkout before `npx netlify-cli deploy --prod`. Netlify applies the migration during deployment. The publish directory is `public/`.

## Private reports and Discord

1. For another domain, update the canonical origin in `netlify/functions/owner.mjs`, `scripts/pair-owner.mjs` and the queue URL in `tickets.mjs`. Save a random 32-byte secret encoded as 64 lowercase hex characters in the owner's Mac login Keychain as a generic password for service `StrangerUpon Ticket Queue`, account `owner`. Set `TICKET_SETUP_SHA256` in production to the SHA-256 hex digest of those 64 characters with no trailing newline. Use separate credentials and a separate database for testing.
2. Enable [Netlify Forms detection](https://docs.netlify.com/manage/forms/setup/) and configure an [email notification](https://docs.netlify.com/manage/forms/notifications/) for the hidden `problem` form to the owner alone. In production the functions send a fixed alert for a new report or successful claim. The database holds the reports even if the email fails. Existing Forms submissions stay in Netlify.
3. For Discord alerts, create a private channel without additional roles or members. Store its webhook URL as a production secret named `DISCORD_ALERT_WEBHOOK`. Server administrators can see private channels. The webhook receives only a generic notification and a link to the locked queue. To add Discord follow-up, create a dedicated app in the [Discord Developer Portal](https://discord.com/developers/applications) and install it on your server with the `applications.commands` scope. In **#ticket-claims**, allow verified members to view the channel and use application commands. Disable ordinary posting and attachments. Restrict **/claim** to this channel in the server integration settings. No message-reading permission is needed.
4. Set `DISCORD_APPLICATION_ID`, `DISCORD_PUBLIC_KEY` (the hex verification key), `DISCORD_GUILD_ID` and `DISCORD_TICKET_CHANNEL_ID` in Netlify Functions. Deploy the migration and functions, then set the app's [Interactions Endpoint URL](https://docs.discord.com/developers/interactions/overview) to `https://strangerupon.online/api/discord` or the equivalent on your domain. If deploying your own instance, update both Discord invites in `public/index.html`.
5. In a private shell, supply `DISCORD_APPLICATION_ID`, `DISCORD_GUILD_ID` and `DISCORD_BOT_TOKEN`. Run `npm run discord:register` once to create or update the [server command](https://docs.discord.com/developers/interactions/application-commands). Unset the bot token afterward. The deployed functions only need the public verification key and IDs for Discord.
6. Once the endpoint and command work, set `DISCORD_CLAIMS_ENABLED=true` in production Netlify Functions and deploy. Both forms hide the checkbox unless this flag, the verification key and all three IDs are configured. Test with a harmless report from a regular server member. Confirm that **/claim** answers privately, no report appears in the channel, and the owner sees the correct Discord identity. Check the notification inbox and confirm a second account cannot claim the same number. To pause new claims, set the flag to `false` and redeploy. Leave the endpoint and app connected for seven days so existing numbers can still be claimed.

Run `npm run queue:pair` once on the owner’s Mac. The launcher uses Keychain to open the canonical site in the default browser with a ten-minute pairing approval. Keep that tab private. Select **Connect security key** and follow the browser prompts. You can retry in the same tab if you cancel. If you close it or the approval expires, run the command again. The browser may ask for a PIN and a second touch to sign in.

After pairing, open `/queue/` and select **Unlock with security key**. Only a signed response from the paired key unlocks the queue. Pairing stores a public credential. The launcher cannot replace a paired key. Losing your key requires an administrator to reset enrollment in the database. A new sign-in replaces the previous session.

Child safety reports appear first. Search by the internal `SU-` reference or switch to resolved reports. Locking or 15 minutes without an authenticated queue request expires the session. The owner can respond manually in Discord using the linked account. A first claim reopens a resolved ticket. Closing a ticket leaves any link block in place.

The private number is separate from the owner reference. The database stores only a digest for claim verification. Site reports use the existing voting receipt to identify the link and save the report and block together. The queue shows a plain-text hostname with dots escaped, without the destination path, query or preview. General messages are untrusted plain text.

## What gets reviewed

Only submit links you’re comfortable sharing with strangers. The server checks the hostname with [Cloudflare for Families](https://developers.cloudflare.com/1.1.1.1/setup/) and checks each redirect. An ordinary review uses up to two billed OpenRouter requests within nine seconds. A browser retry can bring the total to four per page.

1. [Jev 1.14](https://openrouter.ai/docs/guides/community/multimodal-decisions) checks for device and account threats such as phishing, fake updates and malicious downloads. It sees the final URL, excerpts, media descriptions, any sampled images and simple indicators of password fields, download links and installers. The initial review reads HTML without running scripts.
2. Only after Jev clears the page, GPT-4.1 mini reviews the same evidence for suitability for a 13-year-old and classifies what a stranger can do on that page. The server requires both a safe verdict and a public work, game, tool, collection or community people can explore. It skips routine organization pages, self-promotion and stores. A football club’s fixture list is a poor fit, while its historical photo archive can qualify. A public art gallery can offer optional minting as long as visitors can explore the art without connecting a wallet.

The server checks the full extracted text against local filters before sampling. Both reviewers get up to 20,000 characters of main text. Longer pages contribute five excerpts spaced from start to finish. Headings, menu labels, media descriptions, conditional text and content outside the main section help distinguish a collection from its navigation and shop. If the combined page description exceeds 28,000 UTF-8 bytes, the server takes shorter samples across the same page.

With fewer than 12 characters of body text, the server requires visual evidence from a foreground image or the HTML body background. It also looks for artwork on pages dominated by controls and for figures or large main images on articles. It samples up to three images from across the best matching group in document order. Animated GIFs and WebP images can use all three slots for the start, middle and end. For longer GIFs that exceed the normal animation limits, the server can use just the opening frame to supplement an existing text review.

Every image gets the same HTTPS, domain, public IP and redirect checks as the page. The page and images share seven seconds. Downloads are limited to 1 MiB each. Gzip-compressed HTML can expand to 10 MiB. Larger pages get a size-specific rejection before either model runs. Both reviewers receive the same JPEG samples, resized proportionally and padded when needed to keep each side between 280 and 512 pixels. The original files and their metadata stay out of both requests.

A missing illustration (HTTP 404 or 410) can be skipped on a page with at least 240 characters of text that is not predominantly controls. A failed security check, inaccessible image or corrupt file never qualifies for that exception.

If the initial sample is too sparse or a reviewer cannot decide, the server can request one isolated browser preview. The browser runs page scripts and returns visible text, markup for local safety checks and one screenshot. The server combines that evidence with the original sample and starts again with Jev. A clear rejection ends review immediately. Both reviewers must approve the final evidence. An inconclusive result keeps the submission out of the queue.

A provider failure or invalid response stops the swap and asks the visitor to retry. The server rechecks links that have waited more than five minutes. The submission, rechecks, backups and retries share a 40-second review budget. Failed submissions and reviewer outages leave the queue unchanged. If the selected link was reported and no backup qualifies, the server replaces just that link with the approved submission. It tells the visitor their link was queued without issuing a voting receipt or counting a conversion.

Sampling can miss other images, animation frames, video, JavaScript-rendered content and sites that change after review. **Report this site** quarantines the exact URL using the voting receipt. The reviewer also checks redirects and sampled image URLs against that list before fetching them. This does not block every variation of a link or an entire domain. The separate feedback form does not quarantine links.

## Browser review setup

For production, set `REVIEW_BROWSER_WS` as a server-only Netlify Functions secret pointing to an authenticated `wss://` Chrome DevTools Protocol endpoint. Use a disposable sandboxed browser per connection, blocked outbound network access, a short session lifetime and no recording. The endpoint receives the public page URL, HTML and permitted assets. Keep it separate from production data and credentials. Never expose a personal browser’s debugging port. No Brave Search key is used.

For Netlify Dev with Google Chrome installed, use `REVIEW_BROWSER_LOCAL=chrome`. Local launch requires `NETLIFY_DEV=true`. Without either configuration the ordinary review and missing-illustration handling still work. Pages that need a browser cannot pass. The function logs `browser_unconfigured` in that case.

The browser has 6.5 seconds to replay the checked HTML offline. The server can supply up to 12 additional same-origin HTTPS requests including redirects, limited to 1 MiB per asset and 4 MiB total. The same URL, DNS, IP and quarantine checks apply. Scripts, styles, raster images and JSON or plain-text GET requests can load. No browser cookies, form submissions or third-party scripts are forwarded. Pages that require a login, external scripts or unsupported media can remain unreviewable.

The logs distinguish page extraction, visual evidence, device review and content review using fixed categories. They exclude the submitted URL, page contents, screenshot and raw reviewer responses.

## Source guide

| Path | Purpose |
| --- | --- |
| `public/` | Browser interface, artwork and swap form |
| `netlify/functions/swap.mjs` | Handles swaps and reports |
| `netlify/functions/tickets.mjs`, `tickets.mjs` | Saves reports, checks owner access and manages the queue |
| `netlify/functions/discord.mjs` | Verifies signed Discord interactions and links a claim to one account |
| `netlify/functions/owner.mjs` | Pairs a single security key and verifies WebAuthn sign-ins |
| `public/queue/` | Owner interface with no ad scripts |
| `netlify/functions/vote.mjs` | Records a vote and returns the hostname’s net score |
| `netlify/functions/elsewhere.mjs` | Offers another reviewed pick after a vote |
| `receipt-request.mjs` | Checks requests and hashes browser IDs |
| `exchange.mjs` | Applies domain rules and coordinates exchanges |
| `moderation.mjs` | Retrieves and reviews public pages |
| `render.mjs` | Captures a restricted browser preview for inconclusive reviews |
| `visual.mjs` | Validates raster images and samples bounded animation frames |
| `netlify/database/migrations/` | Postgres tables and atomic swap function |
| `test/` | Moderation, retry, reporting and concurrency tests |
| `brand/` | Transparent logo and X header |

The popular-domain filter excludes the first 100 domains in the December 12, 2026 [Tranco ranking](https://tranco-list.eu/) and their subdomains, including redirects to those sites. Ranks 101–500 go through the normal safety and discovery checks. To refresh the ranking, replace `top500.json` with the first 500 domain names in rank order from the [daily CSV](https://tranco-list.eu/top-1m.csv.zip), update the date in `exchange.mjs`, and run the tests.

Footer icons come from [Simple Icons](https://github.com/simple-icons/simple-icons/tree/13.21.0). X and GitHub are trademarks of their respective owners.

## Donate

If you found this to be useful, consider donating by sending magic internet monies to:

```text
sol: 8qjvgQJL4jkqL3fWrREc95t1aHQengJsjh2UjQ7QpjX2
evm: 0xa2c0abd1a1fcb5aee12f80651ae7f646371a66ed
```
