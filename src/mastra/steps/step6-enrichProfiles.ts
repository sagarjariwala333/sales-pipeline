import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { ScoredCommentSchema, EnrichedLeadSchema, BioAnalysisSchema, type ScoredComment, type EnrichedLead, type BioAnalysis } from '../types/index.js';
import { generateObject } from 'ai';
import { openrouter, getOpenRouterModel } from '../utils/openRouterConfig.js';
import { loginToInstagram } from './step2-scrapeHashtags.js';

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const randomDelay = (min: number, max: number) => delay(Math.floor(Math.random() * (max - min + 1)) + min);

// ── Controls ──────────────────────────────────────────────────────────────────
const SCRAPE_TABS = 5;       // parallel profile scraping tabs
const BIO_BATCH_SIZE = 20;   // profiles per LLM bio-analysis call
const BIO_PARALLEL = 3;      // parallel LLM bio-analysis calls
// ─────────────────────────────────────────────────────────────────────────────

// ── Scrape a single profile on a given page/tab ───────────────────────────────
async function scrapeProfile(
  page: Page,
  username: string,
  tabIndex: number
): Promise<{ fullName: string; bio: string; followerCount: number } | null> {
  try {
    await page.goto(`https://www.instagram.com/${username}/`, {
      waitUntil: 'domcontentloaded',
      timeout: 20_000,
    });
    await delay(1500);

    const url = page.url();
    if (url.includes('page-not-found') || url.includes('sorry') || url.includes('challenge')) {
      console.log(`[TAB-${tabIndex}] @${username} — skipped (not found / captcha)`);
      return null;
    }

    const data = await page.evaluate(() => {
      const fullNameEl =
        document.querySelector('h2') ||
        document.querySelector('header h1') ||
        document.querySelector('span.x1lliihq');

      const bioEl =
        document.querySelector('span._ap3a') ||
        document.querySelector('header section span[dir="auto"]') ||
        document.querySelector('header section ul + div span') ||
        document.querySelector('header section div span');

      let followerCount = 0;
      document.querySelectorAll('header ul li').forEach(li => {
        if (li.textContent?.toLowerCase().includes('follower')) {
          const span = li.querySelector('span[title]') || li.querySelector('span span') || li.querySelector('span');
          const raw = span?.getAttribute('title') || span?.textContent || '0';
          followerCount = parseInt(raw.replace(/[^0-9]/g, '')) || 0;
        }
      });

      return {
        fullName: (fullNameEl?.textContent || '').trim(),
        bio: (bioEl?.textContent || '').trim(),
        followerCount,
      };
    });

    return data;
  } catch (error: any) {
    console.error(`[TAB-${tabIndex}] Error scraping @${username}: ${error.message}`);
    return null;
  }
}

// ── One worker: scrapes a slice of usernames on its own tab ───────────────────
async function scrapeProfilesOnTab(
  page: Page,
  usernames: string[],
  tabIndex: number
): Promise<Map<string, { fullName: string; bio: string; followerCount: number }>> {
  const results = new Map<string, { fullName: string; bio: string; followerCount: number }>();

  for (let i = 0; i < usernames.length; i++) {
    const username = usernames[i];
    console.log(`[TAB-${tabIndex}] Profile ${i + 1}/${usernames.length}: @${username}`);

    if (page.url().includes('challenge')) {
      console.warn(`[TAB-${tabIndex}] Captcha detected. Stopping this tab.`);
      break;
    }

    const data = await scrapeProfile(page, username, tabIndex);
    if (data) results.set(username, data);

    await randomDelay(2000, 4000);
  }

  console.log(`[TAB-${tabIndex}] ✅ Done — ${results.size} profiles scraped`);
  return results;
}

// ── Batch AI bio analysis ─────────────────────────────────────────────────────
async function analyzeBiosInBatch(
  profiles: Array<{ username: string; bio: string; followerCount: number }>
): Promise<Map<string, BioAnalysis>> {
  const biosText = profiles
    .map((p, i) => `${i + 1}. @${p.username} (${p.followerCount} followers): "${p.bio}"`)
    .join('\n');

  try {
    const result = await generateObject({
      model: openrouter(getOpenRouterModel()),
      schema: z.object({
        results: z.array(z.object({
          username: z.string(),
          isFromGujarat: z.boolean(),
          isIndividual: z.boolean(),
          language: z.enum(['english', 'hindi', 'gujarati', 'hinglish']),
          extractedLocation: z.string(),
        })),
      }),
      prompt: `Analyze these ${profiles.length} Instagram bios for a skincare clinic lead generation pipeline in Surat, Gujarat, India.

For each profile determine:
- username: exact username as given
- isFromGujarat: true if bio mentions Surat, Gujarat, or any Gujarat city/area
- isIndividual: true if this is a real person (not a business, clinic, salon, spa, brand, store)
- language: primary language (english, hindi, gujarati, hinglish)
- extractedLocation: any location mentioned in bio (empty string if none)

Profiles:
${biosText}

Return results array with EXACTLY ${profiles.length} items in the same order.`,
    });

    const map = new Map<string, BioAnalysis>();
    for (const r of result.object.results) {
      map.set(r.username, {
        isFromGujarat: r.isFromGujarat,
        isIndividual: r.isIndividual,
        language: r.language,
        extractedLocation: r.extractedLocation,
      });
    }
    return map;
  } catch (error) {
    console.error('[ENRICH] Bio analysis batch failed:', error);
    const map = new Map<string, BioAnalysis>();
    for (const p of profiles) {
      map.set(p.username, { isFromGujarat: false, isIndividual: true, language: 'english', extractedLocation: '' });
    }
    return map;
  }
}

// ── Main Step ─────────────────────────────────────────────────────────────────
export const enrichProfilesStep = createStep({
  id: 'enrich-profiles',
  inputSchema: z.array(ScoredCommentSchema),
  outputSchema: z.array(EnrichedLeadSchema),
  execute: async ({ inputData }: { inputData: ScoredComment[] }): Promise<EnrichedLead[]> => {
    const scoredComments = inputData;
    const uniqueUsernames = [...new Set(scoredComments.map(c => c.username))];
    console.log(`[ENRICH] ${uniqueUsernames.length} unique profiles to enrich across ${SCRAPE_TABS} parallel tabs`);

    let browser: Browser | null = null;

    try {
      browser = await chromium.launch({
        headless: false,
        args: ['--disable-blink-features=AutomationControlled', '--no-sandbox', '--disable-setuid-sandbox'],
      });

      const context: BrowserContext = await browser.newContext({
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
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
      console.log('[ENRICH] Logging in...');
      const loginPage = await context.newPage();
      await loginToInstagram(loginPage);

      // ── Step 2: Open 5 tabs, split usernames evenly across them ──────────
      const tabCount = Math.min(SCRAPE_TABS, uniqueUsernames.length);
      const pages: Page[] = [loginPage];
      for (let i = 1; i < tabCount; i++) {
        pages.push(await context.newPage());
        await delay(400); // small stagger
      }

      // Split usernames into tabCount slices
      const slices: string[][] = Array.from({ length: tabCount }, () => []);
      uniqueUsernames.forEach((username, i) => {
        slices[i % tabCount].push(username);
      });

      slices.forEach((slice, i) => {
        console.log(`[ENRICH] Tab ${i + 1} will scrape ${slice.length} profiles`);
      });

      // ── Step 3: Run all tabs in parallel ──────────────────────────────────
      console.log(`[ENRICH] Starting parallel scrape on ${tabCount} tabs...`);
      const tabResults = await Promise.allSettled(
        pages.map((page, i) => scrapeProfilesOnTab(page, slices[i], i + 1))
      );

      // Merge all tab results into one map
      const scrapedProfiles = new Map<string, { fullName: string; bio: string; followerCount: number }>();
      for (const res of tabResults) {
        if (res.status === 'fulfilled') {
          res.value.forEach((val, key) => scrapedProfiles.set(key, val));
        } else {
          console.error('[ENRICH] A tab failed:', res.reason);
        }
      }

      console.log(`[ENRICH] Scraped ${scrapedProfiles.size}/${uniqueUsernames.length} profiles. Analyzing bios with AI...`);

      // ── Step 4: Batch AI bio analysis (parallel) ──────────────────────────
      const profilesToAnalyze = Array.from(scrapedProfiles.entries()).map(([username, data]) => ({
        username,
        bio: data.bio,
        followerCount: data.followerCount,
      }));

      const bioChunks: typeof profilesToAnalyze[] = [];
      for (let i = 0; i < profilesToAnalyze.length; i += BIO_BATCH_SIZE) {
        bioChunks.push(profilesToAnalyze.slice(i, i + BIO_BATCH_SIZE));
      }

      console.log(`[ENRICH] ${bioChunks.length} bio-analysis chunk(s), ${BIO_PARALLEL} in parallel`);

      const bioAnalysisMap = new Map<string, BioAnalysis>();

      for (let i = 0; i < bioChunks.length; i += BIO_PARALLEL) {
        const parallelChunks = bioChunks.slice(i, i + BIO_PARALLEL);
        const results = await Promise.allSettled(parallelChunks.map(chunk => analyzeBiosInBatch(chunk)));

        for (const res of results) {
          if (res.status === 'fulfilled') {
            res.value.forEach((val, key) => bioAnalysisMap.set(key, val));
          } else {
            console.error('[ENRICH] Bio batch failed:', res.reason);
          }
        }
      }

      // ── Step 5: Build enriched leads ──────────────────────────────────────
      const usernameToComments = new Map<string, ScoredComment[]>();
      for (const comment of scoredComments) {
        const existing = usernameToComments.get(comment.username) || [];
        existing.push(comment);
        usernameToComments.set(comment.username, existing);
      }

      const enrichedLeads: EnrichedLead[] = [];

      for (const username of uniqueUsernames) {
        const profileData = scrapedProfiles.get(username);
        if (!profileData) continue;

        const bioAnalysis = bioAnalysisMap.get(username) ?? {
          isFromGujarat: false,
          isIndividual: true,
          language: 'english' as const,
          extractedLocation: '',
        };

        // Hard rule: 500+ followers = not an individual
        const isIndividual = profileData.followerCount <= 500 && bioAnalysis.isIndividual;

        for (const comment of (usernameToComments.get(username) || [])) {
          enrichedLeads.push({
            username: comment.username,
            commentText: comment.commentText,
            postUrl: comment.postUrl,
            timestamp: comment.timestamp,
            sourceTrack: comment.sourceTrack,
            intentScore: comment.intentScore,
            isSuratMentioned: comment.isSuratMentioned,
            language: comment.language,
            fullName: profileData.fullName,
            profileUrl: `https://www.instagram.com/${username}/`,
            bio: profileData.bio,
            location: bioAnalysis.extractedLocation,
            followerCount: profileData.followerCount,
            isIndividual,
          });
        }
      }

      console.log(`[ENRICH] Total enriched: ${enrichedLeads.length}`);

      const individualLeads = enrichedLeads.filter(l => l.isIndividual);
      console.log(`[ENRICH] ✅ Individual leads: ${individualLeads.length}`);

      return individualLeads;

    } catch (error) {
      console.error('[ENRICH] Fatal error:', error);
      throw error;
    } finally {
      if (browser) await browser.close();
    }
  },
});