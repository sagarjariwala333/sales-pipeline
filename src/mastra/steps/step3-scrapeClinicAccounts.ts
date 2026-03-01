import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { chromium, type Browser, type Page } from 'playwright';
import { RawCommentSchema, type RawComment } from '../types/index.js';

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

export const scrapeClinicAccountsStep = createStep({
  id: 'scrape-clinic-accounts',
  inputSchema: z.object({
    clinicHandles: z.array(z.string()),
  }),
  outputSchema: z.array(RawCommentSchema),
  execute: async ({ inputData }: { inputData: { clinicHandles: string[] } }): Promise<RawComment[]> => {
    const { clinicHandles } = inputData;
    const allComments: RawComment[] = [];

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
          console.error('Timeout waiting for username field in Clinic Accounts step.');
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

        // Wait for login or post-login navigation
        console.log('Waiting for post-login navigation...');
        try {
          await page.waitForNavigation({ waitUntil: 'networkidle', timeout: 30000 });
        } catch (e) {
          console.log('Post-login navigation took longer than expected.');
        }

        if (page.url().includes('challenge')) {
          throw new Error('Instagram challenge detected. Please login manually and try again.');
        }

        console.log('Login successful!');
      }

      for (const handle of clinicHandles) {
        console.log(`Scraping clinic: @${handle}`);

        const profileUrl = `https://www.instagram.com/${handle.replace('@', '')}/`;
        await page.goto(profileUrl, { waitUntil: 'networkidle' });
        await delay(3000);

        if (page.url().includes('challenge')) {
          console.log('Captcha detected. Stopping scrape.');
          break;
        }

        if (page.url().includes('page-not-found') || page.url().includes('sorry')) {
          console.log(`Account @${handle} not found or unavailable. Skipping.`);
          await randomDelay(10000, 20000);
          continue;
        }

        const isPrivate = await page.evaluate(() => {
          const privateText = document.body.innerText.toLowerCase();
          return privateText.includes('private') && privateText.includes('follow');
        });

        if (isPrivate) {
          console.log(`Account @${handle} is private. Skipping.`);
          await randomDelay(10000, 20000);
          continue;
        }

        const postLinks: string[] = await page.evaluate(() => {
          const links = document.querySelectorAll('a[href*="/p/"]');
          const result: string[] = [];
          links.forEach((link) => {
            const href = link.getAttribute('href');
            if (href) result.push(href);
          });
          return result.slice(0, 15);
        });

        console.log(`Found ${postLinks.length} posts for @${handle}`);

        for (const postUrl of postLinks) {
          const fullPostUrl = postUrl.startsWith('http') ? postUrl : `https://www.instagram.com${postUrl}`;
          await page.goto(fullPostUrl, { waitUntil: 'networkidle' });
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

                if (username && text && !username.includes('p/') && !username.includes('explore')) {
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
              postUrl: fullPostUrl,
              timestamp: comment.timestamp,
              sourceTrack: 'clinic',
            });
          }

          await randomDelay(3000, 7000);
        }

        await randomDelay(10000, 20000);

        if (page.url().includes('challenge') || page.url().includes('rate')) {
          console.log('Rate limit or captcha detected. Stopping scrape.');
          break;
        }
      }

      console.log(`Total comments collected: ${allComments.length}`);
    } catch (error) {
      console.error('Error during scraping:', error);
      throw error;
    }

    return allComments;
  },
});

export async function closeSharedBrowser(): Promise<void> {
  if (sharedBrowser) {
    await sharedBrowser.close();
    sharedBrowser = null;
    sharedPage = null;
  }
}
