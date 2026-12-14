# Phase 1 data test: brief for each shop agent

Goal: find out, with evidence, the cheapest reliable way to read an Australian PC shop's WHOLE catalogue
(every product in a category, with price, stock and identity), for a free price-comparison site that runs a
scheduled job every 10-30 minutes. This is research only: do NOT edit anything in the repository.

## Rules
- Use Bash + curl for raw responses (not WebFetch, which rewrites pages):
  `curl -sS -A "Mozilla/5.0 (compatible; personal-pc-price-tracker/1.0)" -H "Accept-Language: en-AU" -o FILE -w "%{http_code} %{size_download}\n" URL`
- At most ~40 requests per shop. `sleep 2` between requests to the same host.
- Read robots.txt first and record what it allows/disallows for category, search, product, sitemap and API paths.
- If you get 403/429/a challenge page, record it exactly (status + first 300 chars). Do not try to get around it:
  no CAPTCHA solving, no browser impersonation, no proxies.
- Do not use undocumented private API keys (e.g. an embedded Algolia key); you may NOTE that one exists.

## For each shop, find out
1. robots.txt: relevant rules, crawl-delay, sitemap URLs.
2. Sitemaps: do they exist, do they list product URLs, how many, do they carry lastmod? (A product sitemap is the best bulk index.)
3. Category listing for GRAPHICS CARDS and POWER SUPPLIES: URL pattern, items per page (and max page size via a query param if any),
   pages needed for the whole category, and which fields each listed item shows: name, price, stock, URL, shop SKU,
   maker part number (MPN), barcode (GTIN/EAN), brand, image, rating.
4. One product page: is there schema.org Product JSON-LD? Which of price, availability, sku, mpn, gtin/gtin13, brand, aggregateRating,
   image does it carry? Is there a specification table (key/value), and what is its HTML structure (give a CSS selector)?
5. Any public JSON endpoint the page itself uses for listings (e.g. Shopify `/products.json`, `/collections/x/products.json`,
   a documented feed) that robots.txt allows. Note it; try it once if allowed.
6. Shipping: is a shipping cost shown on the listing/product page, or only at checkout?
7. Request budget: requests needed to (a) refresh prices for all GPUs, (b) refresh the whole PC-parts catalogue.

## Save evidence
Save one category page and one product page per shop (raw, trimmed to < 600 KB) as fixtures in
`docs/research/phase1/raw/<shop>-category.html` and `<shop>-product.html`
(or .json). These become parser test fixtures later.

## Report
Write `docs/research/phase1/<shop>.json` per shop:
{
  "shop": "", "robots": {"allowsCategory": bool, "allowsProduct": bool, "allowsSearch": bool, "crawlDelay": null|n, "notes": ""},
  "sitemap": {"exists": bool, "productUrls": n|null, "lastmod": bool, "url": ""},
  "listing": {"urlPattern": "", "perPage": n, "maxPerPage": n|null, "gpuPages": n, "fields": ["name","price",...], "blocked": false},
  "product": {"jsonLd": bool, "fields": ["price","availability","sku","mpn","gtin",...], "specTable": bool, "specSelector": "", "blocked": false},
  "jsonEndpoint": {"exists": bool, "url": "", "allowed": bool, "notes": ""},
  "shipping": "listing|product|checkout-only|free-over-X|unknown",
  "budget": {"gpuRefresh": n, "fullCatalogue": n},
  "verdict": "bulk-ready | product-pages-only | aggregator-only | blocked",
  "evidence": ["exact URLs you fetched with status codes"],
  "notes": "anything surprising"
}
Reply in under 120 words: verdict per shop and the single most important finding.
