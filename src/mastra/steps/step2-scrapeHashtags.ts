import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { RawCommentSchema, type RawComment } from '../types/index.js';
import fs from 'fs';
import path from 'path';
import { MAX_POSTS_PER_HASHTAG, MAX_COMMENTS_PER_POST, MAX_HASHTAGS } from '../utils/constants.js';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function captureDebugInfo(page: Page, name: string) {
  try {
    const debugDir = path.join(process.cwd(), 'output', 'debug');
    fs.mkdirSync(debugDir, { recursive: true });
    await page.screenshot({ path: path.join(debugDir, `${name}.png`), fullPage: true });
    console.log(`[DEBUG] Screenshot: output/debug/${name}.png`);
  } catch (e) {
    console.error('[DEBUG] Failed to capture screenshot:', e);
  }
}

export async function loginToInstagram(page: Page): Promise<void> {
  const username = process.env.INSTAGRAM_USERNAME;
  const password = process.env.INSTAGRAM_PASSWORD;
  if (!username || !password) {
    throw new Error('INSTAGRAM_USERNAME and INSTAGRAM_PASSWORD must be set in .env');
  }

  console.log('[LOGIN] Navigating to login page...');
  await page.goto('https://www.instagram.com/accounts/login/', {
    waitUntil: 'domcontentloaded',
    timeout: 60_000,
  });
  await delay(5000);

  // Dismiss cookie/consent dialog
  const cookieSelectors = [
    'button:has-text("Allow all cookies")',
    'button:has-text("Accept All")',
    'button:has-text("Allow essential and optional cookies")',
    'button:has-text("Only allow essential cookies")',
    'button:has-text("Decline optional cookies")',
    'button:has-text("Accept")',
    '[data-testid="cookie-policy-manage-dialog-accept-button"]',
  ];
  for (const sel of cookieSelectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 3000 })) {
        await btn.click();
        console.log(`[LOGIN] Cookie dismissed: ${sel}`);
        await delay(2000);
        break;
      }
    } catch { }
  }

  // Find username field
  const usernameSelectors = [
    'input[name="username"]',
    'input[autocomplete="username"]',
    'input[aria-label="Phone number, username, or email"]',
    'input[type="text"]',
    '#loginForm input[type="text"]',
  ];
  let usernameField = null;
  for (const sel of usernameSelectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.isVisible({ timeout: 5000 })) { usernameField = el; break; }
    } catch { }
  }
  if (!usernameField) {
    await captureDebugInfo(page, 'login-username-not-found');
    throw new Error('[LOGIN] Could not find username input. Check debug screenshot.');
  }

  // Find password field
  const passwordSelectors = [
    'input[name="password"]',
    'input[type="password"]',
    'input[autocomplete="current-password"]',
  ];
  let passwordField = null;
  for (const sel of passwordSelectors) {
    try {
      const el = page.locator(sel).first();
      if (await el.isVisible({ timeout: 5000 })) { passwordField = el; break; }
    } catch { }
  }
  if (!passwordField) {
    await captureDebugInfo(page, 'login-password-not-found');
    throw new Error('[LOGIN] Could not find password input. Check debug screenshot.');
  }

  await usernameField.click(); await delay(300);
  await usernameField.fill(username); await delay(500);
  await passwordField.click(); await delay(300);
  await passwordField.fill(password); await delay(500);

  // Submit
  const submitSelectors = [
    'button[type="submit"]',
    'button:has-text("Log in")',
    'div[role="button"]:has-text("Log in")',
    '#loginForm button',
  ];
  let submitted = false;
  for (const sel of submitSelectors) {
    try {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 3000 })) { await btn.click(); submitted = true; break; }
    } catch { }
  }
  if (!submitted) throw new Error('[LOGIN] Could not find submit button.');

  await delay(7000);

  // Dismiss post-login popups
  for (let i = 0; i < 4; i++) {
    try {
      const popup = page.locator(
        'button:has-text("Not Now"), button:has-text("Skip"), div[role="button"]:has-text("Not Now")'
      ).first();
      if (await popup.isVisible({ timeout: 3000 })) { await popup.click(); await delay(1500); }
      else break;
    } catch { break; }
  }

  const currentUrl = page.url();
  if (currentUrl.includes('challenge') || currentUrl.includes('two-factor')) {
    await captureDebugInfo(page, 'login-challenge');
    throw new Error('[LOGIN] Challenge/2FA detected. Login manually first.');
  }
  if (currentUrl.includes('/login')) {
    await captureDebugInfo(page, 'login-failed');
    throw new Error('[LOGIN] Still on login page. Check debug screenshot.');
  }

  console.log(`[LOGIN] ✅ Logged in! URL: ${currentUrl}`);
}

// Shared comment extractor — runs inside page.evaluate()
const extractCommentsFromDOM = (maxComments: number): Array<{ username: string; text: string; timestamp: string }> => {
  const result: Array<{ username: string; text: string; timestamp: string }> = [];
  const seen = new Set<string>();
  const textSpans = Array.from(document.querySelectorAll('span[dir="auto"]'));

  for (const span of textSpans) {
    if (result.length >= maxComments) break;
    const text = (span.textContent || '').trim();
    if (!text || text.length < 3) continue;

    let parent: Element | null = span.parentElement;
    let usernameEl: Element | null = null;
    let timeEl: Element | null = null;

    for (let i = 0; i < 8; i++) {
      if (!parent) break;
      const link = parent.querySelector('a[href^="/"]');
      if (link) {
        const href = link.getAttribute('href') || '';
        const parts = href.split('/').filter(Boolean);
        if (parts.length === 1 && !href.includes('/p/') && !href.includes('explore') && !href.includes('reel')) {
          usernameEl = link;
          timeEl = parent.querySelector('time');
          break;
        }
      }
      parent = parent.parentElement;
    }

    if (usernameEl) {
      const href = usernameEl.getAttribute('href') || '';
      const username = href.split('/').filter(Boolean)[0] || '';
      const timestamp = timeEl?.getAttribute('datetime') || new Date().toISOString();
      const key = `${username}::${text}`;
      if (username && !seen.has(key)) {
        seen.add(key);
        result.push({ username, text, timestamp });
      }
    }
  }
  return result;
};

// ── Scrape one hashtag on one tab ─────────────────────────────────────────────
async function scrapeHashtagOnPage(
  page: Page,
  hashtag: string,
  tabIndex: number
): Promise<RawComment[]> {
  const tag = hashtag.replace('#', '').trim();
  const label = `[TAB-${tabIndex}] #${tag}`;
  const comments: RawComment[] = [];

  console.log(`${label} Starting...`);

  await page.goto(
    `https://www.instagram.com/explore/tags/${tag}/`,
    { waitUntil: 'domcontentloaded', timeout: 30_000 }
  );
  await delay(3000);

  if (page.url().includes('challenge')) {
    console.warn(`${label} Captcha detected. Skipping hashtag.`);
    return comments;
  }

  // Wait for post grid
  await page.waitForSelector('a[href*="/p/"]', { timeout: 10000 }).catch(() => { });
  await delay(800);
  await page.evaluate(() => window.scrollBy(0, 400));
  await delay(800);

  // Collect post links
  const postLinks: string[] = await page.evaluate((maxPosts: number) => {
    const seen = new Set<string>();
    document.querySelectorAll('a[href*="/p/"]').forEach(a => {
      const h = a.getAttribute('href') || '';
      if (/\/p\/[A-Za-z0-9_-]+\//.test(h)) seen.add(h);
    });
    return Array.from(seen).slice(0, maxPosts);
  }, MAX_POSTS_PER_HASHTAG);

  console.log(`${label} ${postLinks.length} posts found`);

  if (postLinks.length === 0) {
    await captureDebugInfo(page, `no-posts-${tag}-tab${tabIndex}`);
    return comments;
  }

  for (let i = 0; i < postLinks.length; i++) {
    const postPath = postLinks[i];
    const postUrl = postPath.startsWith('http')
      ? postPath
      : `https://www.instagram.com${postPath}`;

    let grabbed = false;

    // ── Strategy 1: Click thumbnail → modal (no page load) ──
    try {
      const thumb = page.locator(`a[href="${postPath}"]`).first();
      if (await thumb.isVisible({ timeout: 2000 })) {
        await thumb.click();
        await page.waitForSelector('div[role="dialog"], article[role="presentation"]', { timeout: 5000 });
        await delay(800);

        const postComments = await page.evaluate(extractCommentsFromDOM, MAX_COMMENTS_PER_POST);
        console.log(`${label} Post ${i + 1}/${postLinks.length} → ${postComments.length} comments (modal)`);

        for (const c of postComments) {
          comments.push({ username: c.username, commentText: c.text, postUrl, timestamp: c.timestamp, sourceTrack: 'hashtag' });
        }

        grabbed = true;
        await page.keyboard.press('Escape');
        await delay(400);
      }
    } catch { }

    // ── Strategy 2: Fallback — navigate directly ──
    if (!grabbed) {
      try {
        await page.goto(postUrl, { waitUntil: 'domcontentloaded', timeout: 25_000 });
        await delay(1500);

        if (page.url().includes('challenge')) {
          console.warn(`${label} Captcha on post. Stopping this tab.`);
          break;
        }

        await page.evaluate(() => window.scrollBy(0, 400));
        await delay(600);

        const postComments = await page.evaluate(extractCommentsFromDOM, MAX_COMMENTS_PER_POST);
        console.log(`${label} Post ${i + 1}/${postLinks.length} → ${postComments.length} comments (direct)`);

        for (const c of postComments) {
          comments.push({ username: c.username, commentText: c.text, postUrl, timestamp: c.timestamp, sourceTrack: 'hashtag' });
        }

        // Go back to hashtag page for next iteration
        await page.goto(
          `https://www.instagram.com/explore/tags/${tag}/`,
          { waitUntil: 'domcontentloaded', timeout: 25_000 }
        );
        await delay(1500);
        await page.waitForSelector('a[href*="/p/"]', { timeout: 8000 }).catch(() => { });

      } catch (e: any) {
        console.error(`${label} Error on post ${i + 1}: ${e.message}`);
      }
    }

    await delay(300);
  }

  console.log(`${label} ✅ Done — ${comments.length} comments total`);
  return comments;
}

// ── Main Step ─────────────────────────────────────────────────────────────────
export const scrapeHashtagsStep = createStep({
  id: 'scrape-hashtags',
  inputSchema: z.object({
    hashtags: z.array(z.string()),
  }),
  outputSchema: z.array(RawCommentSchema),
  execute: async ({ inputData }: { inputData: { hashtags: string[] } }): Promise<RawComment[]> => {
    const { hashtags } = inputData;
    const hashtagsToProcess = hashtags.slice(0, MAX_HASHTAGS);

    console.log(`[SCRAPER] Starting parallel scrape`);
    console.log(`[SCRAPER] ${hashtagsToProcess.length} hashtags → ${hashtagsToProcess.length} parallel tabs`);
    console.log(`[SCRAPER] ${MAX_POSTS_PER_HASHTAG} posts/hashtag × ${MAX_COMMENTS_PER_POST} comments/post`);

    let browser: Browser | null = null;

    try {
      browser = await chromium.launch({
        headless: false,
        args: [
          '--disable-blink-features=AutomationControlled',
          '--no-sandbox',
          '--disable-setuid-sandbox',
        ],
      });

      // One shared browser context — all tabs share the same login session/cookies
      const context: BrowserContext = await browser.newContext({
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        viewport: { width: 1366, height: 768 },
        locale: 'en-US',
      });

      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'webdriver', { get: () => false });
        // @ts-ignore
        window.chrome = { runtime: {} };
        Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
        Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3] });
      });

      // ── Step 1: Login on first tab ────────────────────────────────────────
      console.log('[SCRAPER] Logging in on tab 1...');
      const loginPage = await context.newPage();
      await loginToInstagram(loginPage);

      // ── Step 2: Open one tab per hashtag (reuse login tab for first hashtag) ──
      const pages: Page[] = [loginPage];
      for (let i = 1; i < hashtagsToProcess.length; i++) {
        const newPage = await context.newPage();
        pages.push(newPage);
        // Small stagger so all tabs don't hit Instagram at exact same millisecond
        await delay(500);
      }

      console.log(`[SCRAPER] ${pages.length} tabs opened. Starting parallel scrape...`);

      // ── Step 3: Run all hashtags in parallel ──────────────────────────────
      const results = await Promise.all(
        hashtagsToProcess.map((hashtag, index) =>
          scrapeHashtagOnPage(pages[index], hashtag, index + 1)
        )
      );

      // ── Step 4: Merge all results ─────────────────────────────────────────
      const allComments: RawComment[] = results.flat();

      console.log(`\n[SCRAPER] ✅ ALL DONE`);
      hashtagsToProcess.forEach((tag, i) => {
        console.log(`  #${tag.replace('#', '')}: ${results[i].length} comments`);
      });
      console.log(`  TOTAL: ${allComments.length} comments`);

      return allComments;

    } catch (error) {
      console.error('[SCRAPER] Fatal error:', error);
      throw error;
    } finally {
      if (browser) await browser.close();
    }
  },
});