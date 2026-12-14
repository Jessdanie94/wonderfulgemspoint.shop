// auto_social_publisher.js
// Fetches unposted products from WooCommerce RSS, converts images to JPEG via wsrv.nl,
// adds UTM tags, publishes to Facebook Page + Instagram Business, and logs to posted_products.json.

import fs from "node:fs";
import path from "node:path";

const GRAPH_VERSION = "v27.0";
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
const LOG_FILE = path.resolve("posted_products.json");

const {
  META_PAGE_ID = "1076733575518653",       // JesseD's Integration (NEVER personal Page 1054654114396483)
  META_IG_USER_ID = "17841469453069974",  // @jessedaniels337
  META_ACCESS_TOKEN,
  STORE_RSS_URLS = "https://wonderfulgemspoint.shop/feed/?post_type=product",
  DRY_RUN = "false",
} = process.env;

if (!META_ACCESS_TOKEN && DRY_RUN !== "true") {
  throw new Error("Missing META_ACCESS_TOKEN environment variable.");
}

// 1. Load or initialize posted_products.json
function loadPostedLog() {
  if (!fs.existsSync(LOG_FILE)) {
    return { posted: [] };
  }
  return JSON.parse(fs.readFileSync(LOG_FILE, "utf8"));
}

function savePostedLog(logData) {
  fs.writeFileSync(LOG_FILE, JSON.stringify(logData, null, 2) + "\n", "utf8");
}

// 2. Parse WooCommerce RSS feed items
function decodeXml(str = "") {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchRssProducts(feedUrls) {
  const products = [];
  for (const url of feedUrls.split(",").map((u) => u.trim()).filter(Boolean)) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to fetch RSS ${url}: ${res.status}`);
    const xml = await res.text();

    const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
    for (const item of items) {
      const title = decodeXml((item.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
      const rawLink = decodeXml((item.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
      const cleanUrl = rawLink.split("?")[0];
      const desc = decodeXml((item.match(/<description>([\s\S]*?)<\/description>/) || [])[1]);

      // Extract first image URL from media:content, enclosure, or content:encoded
      const imgMatch =
        item.match(/<media:content[^>]+url=["']([^"']+)["']/i) ||
        item.match(/<enclosure[^>]+url=["']([^"']+)["']/i) ||
        item.match(/<img[^>]+src=["']([^"']+)["']/i);
      const rawImage = imgMatch ? imgMatch[1] : null;

      if (title && cleanUrl && rawImage) {
        products.push({ title, cleanUrl, description: desc.slice(0, 180), rawImage });
      }
    }
  }
  return products;
}

// 3. Convert Sellvia .webp/.png images to Instagram-safe JPEG via wsrv.nl
function toInstagramJpeg(imageUrl) {
  return `https://wsrv.nl/?url=${encodeURIComponent(imageUrl)}&output=jpg&q=90`;
}

// 4. Build UTM-tagged links & captions
function buildUtmUrl(cleanUrl, source) {
  const sep = cleanUrl.includes("?") ? "&" : "?";
  return `${cleanUrl}${sep}utm_source=${source}&utm_medium=social&utm_campaign=github_auto`;
}

function buildCaptions(product) {
  const fbLink = buildUtmUrl(product.cleanUrl, "facebook");
  const igLink = buildUtmUrl(product.cleanUrl, "instagram");

  const fbCaption = [
    `✨ ${product.title}`,
    "",
    product.description,
    "",
    `🛍️ Grab yours here: ${fbLink}`,
    "",
    "#WonderfulGems #UniqueFinds #OnlineShopping #TrendingNow",
  ].join("\n");

  const igCaption = [
    `✨ ${product.title}`,
    "",
    product.description,
    "",
    `🔗 Shop direct: ${igLink}`,
    "(Link also in bio!)",
    "",
    "#WonderfulGems #UniqueFinds #ShopSmall #TrendingFinds #GiftIdeas",
  ].join("\n");

  return { fbCaption, igCaption };
}

// 5. Publish to Facebook Page (JesseD's Integration)
async function publishFacebookPhoto(imageUrl, caption) {
  const body = new URLSearchParams({
    url: imageUrl,
    caption,
    access_token: META_ACCESS_TOKEN,
  });

  const res = await fetch(`${GRAPH_BASE}/${META_PAGE_ID}/photos`, {
    method: "POST",
    body,
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(`Facebook publish error: ${JSON.stringify(data)}`);
  }
  return data.post_id || data.id;
}

// 6. Publish to Instagram Business (3-step container flow)
async function publishInstagramPhoto(jpegUrl, caption) {
  // Step 1: Create media container
  const createRes = await fetch(`${GRAPH_BASE}/${META_IG_USER_ID}/media`, {
    method: "POST",
    body: new URLSearchParams({
      image_url: jpegUrl,
      caption,
      access_token: META_ACCESS_TOKEN,
    }),
  });
  const container = await createRes.json();
  if (!createRes.ok || !container.id) {
    throw new Error(`IG container error: ${JSON.stringify(container)}`);
  }

  // Step 2: Poll container status until FINISHED
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((r) => setTimeout(r, 3000));
    const statusRes = await fetch(
      `${GRAPH_BASE}/${container.id}?fields=status_code&access_token=${META_ACCESS_TOKEN}`
    );
    const statusData = await statusRes.json();
    if (statusData.status_code === "FINISHED") break;
    if (statusData.status_code === "ERROR") {
      throw new Error(`IG media processing failed: ${JSON.stringify(statusData)}`);
    }
  }

  // Step 3: Publish container
  const pubRes = await fetch(`${GRAPH_BASE}/${META_IG_USER_ID}/media_publish`, {
    method: "POST",
    body: new URLSearchParams({
      creation_id: container.id,
      access_token: META_ACCESS_TOKEN,
    }),
  });
  const published = await pubRes.json();
  if (!pubRes.ok || !published.id) {
    throw new Error(`IG publish error: ${JSON.stringify(published)}`);
  }
  return published.id;
}

// Main execution
async function main() {
  if (META_PAGE_ID === "1054654114396483") {
    throw new Error("Safety stop: refusing to post to personal Facebook Page 1054654114396483.");
  }

  const log = loadPostedLog();
  const alreadyPosted = new Set(log.posted.map((entry) => entry.url));

  const products = await fetchRssProducts(STORE_RSS_URLS);
  const nextProduct = products.find((p) => !alreadyPosted.has(p.cleanUrl));

  if (!nextProduct) {
    console.log("No unposted products remaining in RSS feed.");
    return;
  }

  const jpegUrl = toInstagramJpeg(nextProduct.rawImage);
  const { fbCaption, igCaption } = buildCaptions(nextProduct);

  console.log(`Selected product: ${nextProduct.title}`);
  console.log(`Converted JPEG URL: ${jpegUrl}`);

  if (DRY_RUN === "true") {
    console.log("\n--- DRY RUN (nothing published) ---");
    console.log("Facebook caption:\n", fbCaption);
    console.log("\nInstagram caption:\n", igCaption);
    return;
  }

  const fbPostId = await publishFacebookPhoto(jpegUrl, fbCaption);
  const igMediaId = await publishInstagramPhoto(jpegUrl, igCaption);

  log.posted.push({
    date: new Date().toISOString(),
    title: nextProduct.title,
    url: nextProduct.cleanUrl,
    fb_post_id: fbPostId,
    ig_media_id: igMediaId,
  });
  savePostedLog(log);

  console.log(`Published successfully! FB: ${fbPostId} | IG: ${igMediaId}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
