import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { chromium, type Browser, type Page } from 'playwright';
import { RawCommentSchema, type RawComment } from '../types/index.js';
import fs from 'fs';
import path from 'path';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const randomDelay = (min: number, max: number) => delay(Math.floor(Math.random() * (max - min + 1)) + min);

let sharedBrowser: Browser | null = null;
let sharedPage: Page | null = null;

async function getSharedBrowser(): Promise<{ browser: Browser; page: Page }> {
  if (sharedBrowser && sharedPage) {
    return { browser: sharedBrowser, page: sharedPage };
  }

  console.log('Launching new browser session...');
  const isHeadless = process.env.HEADLESS_SCRAPE !== 'false';
  sharedBrowser = await chromium.launch({ headless: isHeadless });
  const context = await sharedBrowser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  });
  sharedPage = await context.newPage();

  return { browser: sharedBrowser, page: sharedPage };
}

export const scrapeReelsStep = createStep({
  id: 'scrape-reels',
  inputSchema: z.object({
    translatedTerms: z.array(z.string()),
    intentKeywords: z.array(z.string()),
  }),
  outputSchema: z.array(RawCommentSchema),
  execute: async ({ inputData }: { inputData: { translatedTerms: string[]; intentKeywords: string[] } }): Promise<RawComment[]> => {
    const { translatedTerms, intentKeywords } = inputData;
    const allComments: RawComment[] = [];

    const searchTerms = [...new Set([...translatedTerms, ...intentKeywords])].slice(0, 10);

    let page: Page | null = null;

    try {
      const { page: sharedPageInstance } = await getSharedBrowser();
      page = sharedPageInstance;

      const currentUrl = page.url();
      if (currentUrl.includes('login') || (await page.$('input[name="username"]')) || currentUrl.includes('accounts/login')) {
        console.log('Need to login to Instagram...');

        // Stealth script to avoid detection
        await (await sharedBrowser!.contexts()[0]).addInitScript(() => {
          Object.defineProperty(navigator, 'webdriver', { get: () => false });
          // @ts-ignore
          window.chrome = { runtime: {} };
          // @ts-ignore
          Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
        });

        if (!currentUrl.includes('login')) {
          await page.goto('https://www.instagram.com/accounts/login/', { waitUntil: 'networkidle' });
          await delay(2000);
        }

        const username = process.env.INSTAGRAM_USERNAME;
        const password = process.env.INSTAGRAM_PASSWORD;

        if (!username || !password) {
          throw new Error('Instagram credentials not found in environment variables');
        }

        const captureDebugInfo = async (name: string) => {
          if (!page) return;
          try {
            const debugDir = path.join(process.cwd(), 'output', 'debug');
            if (!fs.existsSync(debugDir)) {
              fs.mkdirSync(debugDir, { recursive: true });
            }
            const screenshotPath = path.join(debugDir, `${name}.png`);
            await page.screenshot({ path: screenshotPath });
            console.log(`Debug screenshot saved to: ${screenshotPath}`);
            const htmlPath = path.join(debugDir, `${name}.html`);
            const html = await page.content();
            fs.writeFileSync(htmlPath, html.slice(0, 500000));
            console.log(`Debug HTML snippet saved to: ${htmlPath}`);
            console.log(`Current URL: ${page.url()}`);
          } catch (e) {
            console.error('Failed to capture debug info:', e);
          }
        };

        // Handle cookie consent if it appears
        try {
          const cookieButton = await page.waitForSelector('button:has-text("Allow all cookies"), button:has-text("Accept All"), button:has-text("Allow essential and optional cookies"), button:has-text("Only allow essential cookies")', { timeout: 10000 });
          if (cookieButton) {
            await cookieButton.click();
            console.log('Accepted/Dismissed cookies.');
            await delay(2000);
          }
        } catch (e) {
          // Cookie dialog might not appear
        }

        console.log(`Waiting for login fields at ${page.url()}...`);
        try {
          await page.waitForSelector('input[name="username"], input[aria-label*="Phone number"], input[placeholder*="Phone number"]', { timeout: 45000, state: 'visible' });
        } catch (e) {
          console.error('Timeout waiting for username field in Reels step. Capturing debug info...');
          await captureDebugInfo('reels_login_timeout_v2');
          throw e;
        }

        const usernameField = await page.locator('input[name="username"], input[aria-label*="Phone number"], input[placeholder*="Phone number"]').first();
        await usernameField.fill(username);
        await delay(800);

        const passwordField = await page.locator('input[name="password"]').first();
        await passwordField.fill(password);
        await delay(800);

        const loginSubmitButton = await page.waitForSelector('button[type="submit"], button:has-text("Log in")', { state: 'visible' });
        await loginSubmitButton.click();

        // Wait for navigation or "Save Info" popup
        console.log('Waiting for post-login navigation...');
        try {
          await page.waitForNavigation({ waitUntil: 'networkidle', timeout: 30000 });
        } catch (e) {
          console.log('Navigation timeout, checking for "Save Info" or "Not Now" buttons...');
        }

        // Handle "Save Your Login Info?" popup
        try {
          const notNowButton = await page.waitForSelector('button:has-text("Not Now"), div[role="button"]:has-text("Not Now")', { timeout: 5000 });
          if (notNowButton) {
            await notNowButton.click();
            console.log('Clicked "Not Now" on Save Info popup.');
            await delay(1000);
          }
        } catch (e) {
          // Popup might not appear
        }

        // Handle "Turn on Notifications" popup
        try {
          const notNowNotifications = await page.waitForSelector('button:has-text("Not Now"), div[role="button"]:has-text("Not Now")', { timeout: 5000 });
          if (notNowNotifications) {
            await notNowNotifications.click();
            console.log('Clicked "Not Now" on Notifications popup.');
            await delay(1000);
          }
        } catch (e) {
          // Popup might not appear
        }

        if (page.url().includes('challenge') || page.url().includes('two-factor')) {
          throw new Error('Instagram challenge detected. Please login manually and try again.');
        }

        console.log('Login successful!');
      }

      for (const term of searchTerms) {
        console.log(`Searching for Reels: "${term}"`);

        await page.goto('https://www.instagram.com/explore/', { waitUntil: 'networkidle' });
        await delay(3000);

        // More robust search box detection
        console.log('Waiting for search box...');
        let searchBox = null;
        try {
          searchBox = await page.waitForSelector('input[placeholder="Search"], input[aria-label="Search input"]', { timeout: 15000, state: 'visible' });
        } catch (e) {
          console.log('Search box not immediately found. Clicking search icon...');
          const searchIcon = await page.$('svg[aria-label="Search"], a[href="/explore/"]');
          if (searchIcon) {
            await searchIcon.click();
            await delay(2000);
            searchBox = await page.waitForSelector('input[placeholder="Search"], input[aria-label="Search input"]', { timeout: 10000, state: 'visible' });
          }
        }

        if (!searchBox) {
          console.log('Search box still not found. Trying keyboard shortcut...');
          await page.keyboard.press('Escape'); // Close any popups
          await delay(500);
          await page.keyboard.press('/');
          await delay(2000);
          searchBox = await page.$('input[placeholder="Search"], input[aria-label="Search input"]');
        }

        if (searchBox) {
          await searchBox.click();
          await delay(500);
          await searchBox.fill(term);
          await delay(1500);
          await page.keyboard.press('Enter');
          await delay(500);
          await page.keyboard.press('Enter'); // Twice to be sure
          await delay(5000);
        } else {
          console.error('Could not find search box for term:', term);
          continue;
        }

        if (page.url().includes('challenge')) {
          console.log('Captcha detected. Stopping scrape.');
          break;
        }

        try {
          const reelsTab = await page.$('a[href*="/reels/"]');
          if (reelsTab) {
            await reelsTab.click();
            await delay(2000);
          }
        } catch {
          console.log('Reels tab not found, using general search results');
        }

        const reelLinks: string[] = await page.evaluate(() => {
          const links = document.querySelectorAll('a[href*="/reel/"]');
          const result: string[] = [];
          links.forEach((link) => {
            const href = link.getAttribute('href');
            if (href) result.push(href);
          });
          return [...new Set(result)].slice(0, 20);
        });

        console.log(`Found ${reelLinks.length} Reels for "${term}"`);

        for (const reelUrl of reelLinks) {
          const fullReelUrl = reelUrl.startsWith('http') ? reelUrl : `https://www.instagram.com${reelUrl}`;
          await page.goto(fullReelUrl, { waitUntil: 'networkidle' });
          await randomDelay(3000, 7000);

          if (page.url().includes('challenge')) {
            console.log('Captcha detected. Stopping scrape.');
            break;
          }

          const comments = await page.evaluate(() => {
            const commentElements = document.querySelectorAll('ul li[role="button"]');
            const comments: Array<{ username: string; text: string; timestamp: string }> = [];

            commentElements.forEach((el) => {
              const usernameEl = el.querySelector('a[href*="/"]');
              const textEl = el.querySelector('span[dir="auto"]') || el.querySelector('span');
              const timeEl = el.querySelector('time');

              if (usernameEl && textEl) {
                const href = usernameEl.getAttribute('href') || '';
                const username = href.split('/').filter(Boolean)[0] || '';
                const text = textEl.textContent || '';
                const timestamp = timeEl?.getAttribute('datetime') || new Date().toISOString();

                if (username && text && !username.includes('p/') && !username.includes('reel') && !username.includes('explore')) {
                  comments.push({ username, text, timestamp });
                }
              }
            });

            return comments;
          });

          for (const comment of comments) {
            allComments.push({
              username: comment.username,
              commentText: comment.text,
              postUrl: fullReelUrl,
              timestamp: comment.timestamp,
              sourceTrack: 'reel',
            });
          }

          await randomDelay(3000, 7000);
        }

        await randomDelay(10000, 15000);

        if (page.url().includes('challenge') || page.url().includes('rate')) {
          console.log('Rate limit or captcha detected. Stopping scrape.');
          break;
        }
      }

      console.log(`Total Reel comments collected: ${allComments.length}`);
    } catch (error) {
      console.error('Error during Reels scraping:', error);
      throw error;
    }

    return allComments;
  },
});
