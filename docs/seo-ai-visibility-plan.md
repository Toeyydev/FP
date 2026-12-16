# Folkpaths: SEO and AI search plan

Goal: more travelers find folkpaths.com on Google, ChatGPT, Perplexity, Gemini and Claude, and book direct instead of through GetYourGuide or Viator.

Audit date: 17 December 2026.

## Where we stand

Strong already:
- Fast static site (about 0.6 s to first byte), one H1 per page, canonical URLs, good titles and descriptions.
- Structured data: TravelAgency, TouristTrip, FAQPage, BreadcrumbList, BlogPosting.
- `llms.txt`, and a `robots.txt` that lets AI search bots in and keeps AI training bots out.
- Eleven practical blog guides (Grand Palace tickets, dress code, scam, Wat Pho, Wat Pho at night, ferry to Wat Arun, temple etiquette, Yaowarat food, walking routes, costs).
- Strong review numbers: 4.8/5 from 569 GetYourGuide reviews.

Gaps found:
1. **Cloudflare overrides our robots.txt.** The live file starts with Cloudflare's own "managed" block list, which disallows `ChatGPT-User`, `Claude-User`, `Perplexity-User` and `Google-Agent` before our rules allow them again. Bots may follow either rule.
2. **Cloudflare returns 403 to PerplexityBot**, so Perplexity can't read the site.
3. Tour pages had no `og:image`, so link previews in chat apps and some AI answers showed no picture. *(Fixed in this branch.)*
4. Sitemap had no `<lastmod>`, so crawlers couldn't tell what changed. *(Fixed.)*
5. Meeting points say "check your Bókun confirmation". AI assistants can't answer "where does the Folkpaths Grand Palace tour meet?", and guests compare on exactly that.
6. Tour pages are short (about 500 words). AI answers favor pages that state facts plainly: start times, group size, who it suits, what you'll see.
7. No Google Business Profile link or Google reviews on the site.

## Done in code (branch `feat/seo-ai-visibility`)

- `og:image` and `twitter:image` on every page that lacked one (1600×1000 tour photos).
- Organization schema: legal name "Folkpaths Co., Ltd.", alternate names "Folkpaths" and "Folkpaths Co Ltd" (as listed on GetYourGuide and Tripadvisor), price range ฿550–฿1,800, image, and topics.
- TouristTrip schema: the itinerary already shown on each tour page.
- `/tours/`: an ItemList of all six tours.
- `sitemap.xml`: `<lastmod>` for every page.
- `llms.txt`: a "How to book directly" section and the list of travel guides.

## Owner actions, in priority order

### This week (about 1 hour, biggest effect for AI search)

1. **Cloudflare → AI Crawl Control** (or Security → Bots):
   - Turn **off** "Managed robots.txt" / "Instruct AI bot traffic with robots.txt". Our own file already blocks training bots.
   - Set these to **Allow**: OAI-SearchBot, ChatGPT-User, PerplexityBot, Perplexity-User, Claude-SearchBot, Claude-User.
   - Keep GPTBot, ClaudeBot, Google-Extended, CCBot and Bytespider **blocked** (training only).
   - Turn **on** Crawler Hints. It pings Bing and others (IndexNow) whenever a page changes.
   - Check: `https://folkpaths.com/robots.txt` should then match the file in the repo.
2. **Bing Webmaster Tools**: add folkpaths.com (import from Google Search Console), submit `sitemap.xml`. ChatGPT search leans heavily on Bing's index.
3. **Google Search Console**: confirm the sitemap is submitted. Request indexing for the six tour pages after this branch deploys.

### This month

4. **Google Business Profile** as a tour operator in Bangkok. Set the booking link to `https://folkpaths.com/tours/`, add photos and all six tours as products, and ask every direct guest for a Google review. Google Maps, Gemini and Google's AI Overviews draw on this profile.
5. **Write down the facts AI assistants get asked**, on each tour page, in plain sentences:
   - exact meeting point with a map link, and the end point
   - start times and days it runs
   - maximum group size
   - who it suits (kids, mobility, first-timers)
   - what happens if it rains
   These are facts only you can supply. Add them and they can go into the page and the schema.
6. **New guides** that answer questions travelers type into ChatGPT, each ending with a link to the matching tour:
   - Wat Arun guide (hours, ticket, best time). The only big temple without a guide yet.
   - "Is a Grand Palace guide worth it?" (honest comparison with going alone)
   - Bangkok 1-, 2- and 3-day itineraries
   - "What you'll eat on a Chinatown food tour" (dishes, with photos)
   - Bangkok temples with kids
7. **Square logo file** for the organization schema, which has no `logo` yet. A square PNG of at least 112×112 is the safest format for Google's logo slot; the site's current logos are SVG only.

### Ongoing

8. **Be mentioned where AI looks.** ChatGPT and Perplexity cite Tripadvisor, Reddit, travel blogs and "best food tours in Bangkok" lists. Reply helpfully on r/Bangkok and r/ThailandTourism without hard selling, invite travel writers and creators on a tour, and keep Tripadvisor reviews coming. Use the same name, phone and TAT licence number everywhere.
9. **Don't put "book direct" links in GetYourGuide or Viator listings.** Both forbid it and can delist you. Win direct bookings through search instead.
10. **Measure monthly**:
    - GA4: sessions from `chatgpt.com`, `perplexity.ai`, `gemini.google.com`, `copilot.microsoft.com` (ChatGPT adds `utm_source=chatgpt.com`), and `begin_checkout` from those sources.
    - Search Console: clicks and positions for "grand palace tour", "chinatown food tour bangkok", "wat pho tour".
    - Ask ChatGPT, Perplexity and Gemini the same 5 questions each month ("best Chinatown food tour Bangkok", "Grand Palace guided tour small group", ...) and note whether Folkpaths is named.

## Later

- Thai, Chinese or other language pages, once the English pages are complete. Each language needs real translation and `hreflang` tags.
- Review markup with star ratings only once reviews are collected on folkpaths.com itself. Google doesn't allow star markup built from GetYourGuide or Tripadvisor reviews.
