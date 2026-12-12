function toInstagramJpegUrl(u) {
  if (!u || /\.jpe?g(\?.*)?$/i.test(u)) return u;
  return "https://wsrv.nl/?url=" + encodeURIComponent(u.replace(/^https?:\/\//i, "")) + "&output=jpg&q=90";
}

import fs from 'node:fs';
import path from 'node:path';

const SITEMAP_URLS = (process.env.STORE_RSS_URLS || process.env.STORE_RSS_URL || '')
  .split(',')
  .map((u) => u.trim())
  .filter(Boolean);

const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const META_PAGE_ID = process.env.META_PAGE_ID || '';
const META_IG_USER_ID = process.env.META_IG_USER_ID || process.env.IG_USER_ID || '';
const META_ACCESS_TOKEN = process.env.META_ACCESS_TOKEN || '';
const TIKTOK_ACCESS_TOKEN = process.env.TIKTOK_ACCESS_TOKEN || '';

const HISTORY_FILE = path.resolve('data/social_post_history.json');

function loadHistory() {
  try {
    return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function saveHistory(history) {
  fs.mkdirSync(path.dirname(HISTORY_FILE), { recursive: true });
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 2));
}

function decodeEntities(str = '') {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .trim();
}

async function fetchProductsFromSitemap(sitemapUrl) {
  console.log(`Fetching sitemap: ${sitemapUrl}`);
  const res = await fetch(sitemapUrl);
  if (!res.ok) throw new Error(`Failed to fetch ${sitemapUrl}: ${res.status}`);
  const xml = await res.text();
  const storeName = new URL(sitemapUrl).hostname.replace(/^www\./, '');
  const urlBlocks = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => m[1]);

  return urlBlocks
    .map((block) => {
      const link = (block.match(/<loc>([\s\S]*?)<\/loc>/) || [])[1]?.trim() || '';
      const lastmod = (block.match(/<lastmod>([\s\S]*?)<\/lastmod>/) || [])[1]?.trim() || '';
      const imageUrl = (block.match(/<image:loc>([\s\S]*?)<\/image:loc>/) || [])[1]?.trim() || '';
      const rawTitle = (block.match(/<image:title>([\s\S]*?)<\/image:title>/) || [])[1] || '';
      const slugTitle =
        link
          .split('/')
          .filter(Boolean)
          .pop()
          ?.replace(/-/g, ' ')
          .replace(/\b\w/g, (c) => c.toUpperCase()) || 'Featured Product';
      const title = decodeEntities(rawTitle) || slugTitle;
      return { storeName, title, link, lastmod, imageUrl };
    })
    .filter((item) => item.link && !item.link.endsWith('/shop/') && !item.link.endsWith('/product/'));
}

async function enrichProductFromPage(product) {
  if (product.imageUrl) return product;
  const res = await fetch(product.link);
  if (!res.ok) throw new Error(`Failed to fetch product page ${product.link}: ${res.status}`);
  const html = await res.text();

  const ogImage =
    (html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) || [])[1] ||
    (html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) || [])[1] ||
    '';

  const ogTitle =
    (html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i) || [])[1] ||
    (html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i) || [])[1] ||
    '';

  return {
    ...product,
    title: decodeEntities(ogTitle).replace(/\s*[-–|].*$/, '') || product.title,
    imageUrl: ogImage.trim(),
  };
}

async function generateCopy(product) {
  const prompt = `Write a short, engaging social media post (2-3 sentences + 4 relevant hashtags) promoting this product from ${product.storeName}:
Product: ${product.title}
Link: ${product.link}
Keep it punchy, authentic, and include a clear call to action.`;

  if (OPENAI_API_KEY) {
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-4o-mini',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 220,
        }),
      });
      const data = await res.json();
      const text = data.choices?.[0]?.message?.content?.trim();
      if (text) return text;
    } catch (err) {
      console.warn('[OpenAI] Fallback triggered:', err.message);
    }
  }

  if (ANTHROPIC_API_KEY) {
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'x-api-key': ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'claude-3-5-haiku-latest',
          max_tokens: 220,
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      const data = await res.json();
      const text = data.content?.[0]?.text?.trim();
      if (text) return text;
    } catch (err) {
      console.warn('[Claude] Fallback triggered:', err.message);
    }
  }

  return `✨ Spotlight from ${product.storeName}: ${product.title}\n\nUpgrade your collection today! Shop now 👉 ${product.link} #ShopNow #FeaturedFind #Trending #MustHave`;
}

async function verifyMetaPreflight() {
  if (!META_ACCESS_TOKEN || !META_PAGE_ID) {
    console.log('[Preflight] Skipping Meta (META_ACCESS_TOKEN or META_PAGE_ID missing).');
    return false;
  }
  const url = `https://graph.facebook.com/v26.0/${META_PAGE_ID}?fields=name,instagram_business_account&access_token=${encodeURIComponent(META_ACCESS_TOKEN)}`;
  const res = await fetch(url);
  const data = await res.json();
  if (!res.ok || data.error) {
    console.error('[Preflight] Meta token/page check failed:', data.error?.message || res.status);
    return false;
  }
  console.log(
    `[Preflight] Verified Page "${data.name}" (${data.id}) | Linked IG: ${data.instagram_business_account?.id || META_IG_USER_ID || 'none'}`
  );
  return true;
}

async function publishToFacebook(product, caption) {
  const endpoint = `https://graph.facebook.com/v26.0/${META_PAGE_ID}/photos`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url: product.imageUrl,
      caption: `${caption}\n\nShop here: ${product.link}`,
      access_token: META_ACCESS_TOKEN,
    }),
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    console.error('[Facebook] Error:', data.error?.message || JSON.stringify(data));
    return null;
  }
  console.log(`[Facebook] Published post ID: ${data.post_id || data.id}`);
  return data.post_id || data.id;
}

async function publishToInstagram(product, caption) {
  if (!META_IG_USER_ID) return null;
  const createRes = await fetch(`https://graph.facebook.com/v26.0/${META_IG_USER_ID}/media`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      image_url: toInstagramJpegUrl(product.imageUrl),
      caption: `${caption}\n\nLink in bio: ${product.link}`,
      access_token: META_ACCESS_TOKEN,
    }),
  });
  const container = await createRes.json();
  if (!createRes.ok || container.error) {
    console.error('[Instagram] Container error:', container.error?.message || JSON.stringify(container));
    return null;
  }

  const pubRes = await fetch(`https://graph.facebook.com/v26.0/${META_IG_USER_ID}/media_publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      creation_id: container.id,
      access_token: META_ACCESS_TOKEN,
    }),
  });
  const pubData = await pubRes.json();
  if (!pubRes.ok || pubData.error) {
    console.error('[Instagram] Publish error:', pubData.error?.message || JSON.stringify(pubData));
    return null;
  }
  console.log(`[Instagram] Published media ID: ${pubData.id}`);
  return pubData.id;
}

async function publishToTikTok(product, caption) {
  if (!TIKTOK_ACCESS_TOKEN) {
    console.log('[TikTok] Skipping (TIKTOK_ACCESS_TOKEN not set).');
    return null;
  }
  const res = await fetch('https://open.tiktokapis.com/v2/post/publish/content/init/', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${TIKTOK_ACCESS_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      post_info: {
        title: product.title.slice(0, 90),
        description: `${caption} ${product.link}`.slice(0, 2200),
        privacy_level: 'PUBLIC_TO_EVERYONE',
      },
      source_info: {
        source: 'PULL_FROM_URL',
        photo_cover_index: 0,
        photo_images: [product.imageUrl],
      },
      post_mode: 'DIRECT_POST',
      media_type: 'PHOTO',
    }),
  });
  const data = await res.json();
  if (!res.ok || data.error?.code !== 'ok') {
    console.error('[TikTok] Publish error:', data.error?.message || JSON.stringify(data));
    return null;
  }
  console.log(`[TikTok] Published ID: ${data.data?.publish_id}`);
  return data.data?.publish_id;
}

async function main() {
  if (!SITEMAP_URLS.length) {
    throw new Error('STORE_RSS_URLS is empty. Add your product sitemap URL(s).');
  }

  const history = loadHistory();
  const postedLinks = new Set(history.map((h) => h.link));
  const allProducts = [];

  for (const url of SITEMAP_URLS) {
    try {
      const items = await fetchProductsFromSitemap(url);
      allProducts.push(...items);
    } catch (err) {
      console.error(err.message);
    }
  }

  console.log(`Found ${allProducts.length} total product URL(s) across sitemaps.`);
  if (!allProducts.length) return;

  const unposted = allProducts.filter((p) => !postedLinks.has(p.link));
  const pool = unposted.length ? unposted : allProducts;
  const candidate = pool[Math.floor(Math.random() * pool.length)];
  const selected = await enrichProductFromPage(candidate);

  if (!selected.imageUrl) {
    throw new Error(`Could not find og:image on product page: ${selected.link}`);
  }

  console.log(`Selected [${selected.storeName}]: "${selected.title}"`);
  console.log(`Image URL: ${selected.imageUrl}`);
  const copy = await generateCopy(selected);
  console.log(`Generated Copy:\n${copy}\n`);

  const metaOk = await verifyMetaPreflight();
  let fbId = null;
  let igId = null;
  if (metaOk) {
    fbId = await publishToFacebook(selected, copy);
    igId = await publishToInstagram(selected, copy);
  }
  const ttId = await publishToTikTok(selected, copy);

  if (fbId || igId || ttId) {
    history.push({
      date: new Date().toISOString(),
      store: selected.storeName,
      title: selected.title,
      link: selected.link,
      fbId,
      igId,
      ttId,
    });
    saveHistory(history);
  }
}

main().catch((err) => {
  console.error('Fatal:', err.message);
  process.exit(1);
});
