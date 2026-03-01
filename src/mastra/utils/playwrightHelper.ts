import { chromium, type Browser, type Page, type BrowserContext } from 'playwright';

export interface BrowserConfig {
  headless?: boolean;
  viewport?: { width: number; height: number };
  userAgent?: string;
}

const DEFAULT_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const DEFAULT_VIEWPORT = { width: 1280, height: 720 };

const ANTI_DETECTION_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--disable-dev-shm-usage',
  '--no-sandbox',
  '--disable-setuid-sandbox',
  '--disable-web-security',
  '--disable-features=IsolateOrigins,site-per-process',
  '--allow-high-security-events',
  '--disable-password-manager-reauthentication',
  '--disable-sync',
  '--disable-translate',
  '--metrics-recording-only',
  '--mute-audio',
  '--no-crash-upload',
  '--no-first-run',
  '--ignore-autoplay-restrictions',
  '--ignore-gpu-blocklist',
  '--autoplay-policy=no-user-gesture-required',
];

export async function launchBrowser(config: BrowserConfig = {}): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
  const headless = config.headless ?? true;
  const viewport = config.viewport ?? DEFAULT_VIEWPORT;
  const userAgent = config.userAgent ?? DEFAULT_USER_AGENT;

  try {
    const browser = await chromium.launch({
      headless,
      args: ANTI_DETECTION_ARGS,
    });

    const context = await browser.newContext({
      viewport,
      userAgent,
      locale: 'en-US',
      timezoneId: 'Asia/Kolkata',
      permissions: ['geolocation'],
      geolocation: { latitude: 21.1702, longitude: 72.8311 },
      extraHTTPHeaders: {
        'Accept-Language': 'en-US,en;q=0.9',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
      },
    });

    await context.addInitScript(() => {
      Object.defineProperty(navigator, 'webdriver', {
        get: () => undefined,
      });
      Object.defineProperty(navigator, 'plugins', {
        get: () => [1, 2, 3, 4, 5],
      });
      Object.defineProperty(navigator, 'languages', {
        get: () => ['en-US', 'en'],
      });
      (window.navigator as unknown as { chrome: { runtime: unknown } }).chrome = {
        runtime: {},
      };
    });

    const page = await context.newPage();
    
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        console.log('Console error:', msg.text());
      }
    });

    return { browser, context, page };
  } catch (error) {
    console.error('Failed to launch browser:', error);
    throw error;
  }
}

export async function loginToInstagram(
  page: Page,
  username: string,
  password: string,
  maxRetries: number = 3
): Promise<boolean> {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`Login attempt ${attempt}/${maxRetries}...`);
      
      await page.goto('https://www.instagram.com/accounts/login/', {
        waitUntil: 'networkidle',
        timeout: 30000,
      });

      await randomDelay(2000, 4000);

      const currentUrl = page.url();
      if (currentUrl.includes('challenge')) {
        console.log('Instagram challenge page detected before login');
        return false;
      }

      const usernameInput = await page.$('input[name="username"]');
      const passwordInput = await page.$('input[name="password"]');

      if (!usernameInput || !passwordInput) {
        console.log('Login form not found, page may have changed');
        if (attempt < maxRetries) {
          await randomDelay(3000, 5000);
          continue;
        }
        return false;
      }

      await usernameInput.fill(username);
      await randomDelay(500, 1000);
      
      await passwordInput.fill(password);
      await randomDelay(500, 1000);

      const submitButton = await page.$('button[type="submit"]');
      if (submitButton) {
        await submitButton.click();
      } else {
        await page.keyboard.press('Enter');
      }

      await randomDelay(5000, 8000);

      const postLoginUrl = page.url();

      if (postLoginUrl.includes('challenge')) {
        console.log('Challenge detected after login attempt');
        
        const twoFactor = await page.$('input[name="verificationCode"]');
        if (twoFactor) {
          console.log('2FA required but not supported. Please login manually and try again.');
          return false;
        }

        const suspiciousActivity = await page.$('text=suspicious');
        if (suspiciousActivity) {
          console.log('Suspicious activity detected');
          return false;
        }

        if (attempt < maxRetries) {
          await randomDelay(5000, 10000);
          continue;
        }
        return false;
      }

      if (postLoginUrl.includes('login') || postLoginUrl.includes('accounts/ login')) {
        console.log('Login may have failed, retrying...');
        if (attempt < maxRetries) {
          await randomDelay(5000, 10000);
          continue;
        }
        return false;
      }

      console.log('Login successful!');
      return true;

    } catch (error) {
      console.error(`Login attempt ${attempt} failed:`, error);
      if (attempt < maxRetries) {
        await randomDelay(5000, 10000);
      }
    }
  }

  return false;
}

export function randomDelay(minMs: number, maxMs: number): Promise<void> {
  const delay = Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
  return new Promise((resolve) => setTimeout(resolve, delay));
}

export async function checkForBlock(page: Page): Promise<{ blocked: boolean; reason?: string }> {
  try {
    const url = page.url();
    
    if (url.includes('challenge') || url.includes('spam') || url.includes('suspended')) {
      return { blocked: true, reason: 'Challenge or spam page detected' };
    }

    const pageContent = await page.content();
    const lowerContent = pageContent.toLowerCase();

    const blockIndicators = [
      { pattern: /verify your account/i, reason: 'Account verification required' },
      { pattern: /suspicious activity/i, reason: 'Suspicious activity warning' },
      { pattern: /we couldn\'t find any results/i, reason: 'Rate limit - no results' },
      { pattern: /too many requests/i, reason: 'Too many requests' },
      { pattern: /please wait a few minutes/i, reason: 'Rate limit - please wait' },
      { pattern: /action was blocked/i, reason: 'Action blocked' },
      { pattern: /login to continue/i, reason: 'Session expired - login required' },
    ];

    for (const indicator of blockIndicators) {
      if (indicator.pattern.test(lowerContent)) {
        return { blocked: true, reason: indicator.reason };
      }
    }

    const title = await page.title();
    if (title.toLowerCase().includes('not found') || title.toLowerCase().includes('error')) {
      return { blocked: true, reason: 'Page error or not found' };
    }

    return { blocked: false };

  } catch (error) {
    console.error('Error checking for block:', error);
    return { blocked: true, reason: 'Error during block check' };
  }
}

export async function humanScroll(page: Page): Promise<void> {
  try {
    const viewportHeight = page.viewportSize()?.height ?? 720;
    const scrollHeight = await page.evaluate(() => document.body.scrollHeight);
    
    let currentPosition = 0;
    const stepSize = Math.floor(Math.random() * 200) + 100;
    
    while (currentPosition < scrollHeight) {
      const randomStep = Math.floor(Math.random() * 300) + stepSize;
      currentPosition = Math.min(currentPosition + randomStep, scrollHeight);
      
      await page.evaluate((pos) => window.scrollTo(0, pos), currentPosition);
      
      await randomDelay(300, 800);
      
      if (Math.random() > 0.7) {
        await randomDelay(500, 1500);
      }
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    await randomDelay(300, 600);

  } catch (error) {
    console.error('Error during human scroll:', error);
  }
}

export interface NavigateOptions {
  maxRetries?: number;
  waitUntil?: 'load' | 'domcontentloaded' | 'networkidle' | 'commit';
  timeout?: number;
  checkBlock?: boolean;
}

export async function safeNavigate(
  page: Page,
  url: string,
  options: NavigateOptions = {}
): Promise<boolean> {
  const maxRetries = options.maxRetries ?? 3;
  const waitUntil = options.waitUntil ?? 'networkidle';
  const timeout = options.timeout ?? 30000;
  const checkBlock = options.checkBlock ?? true;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      console.log(`Navigating to ${url} (attempt ${attempt}/${maxRetries})...`);
      
      await page.goto(url, { waitUntil, timeout });
      
      await randomDelay(2000, 4000);

      if (checkBlock) {
        const blockCheck = await checkForBlock(page);
        if (blockCheck.blocked) {
          console.log(`Block detected: ${blockCheck.reason}`);
          
          if (attempt < maxRetries) {
            const waitTime = Math.pow(2, attempt) * 5000;
            console.log(`Waiting ${waitTime}ms before retry...`);
            await randomDelay(waitTime, waitTime + 3000);
            continue;
          }
          return false;
        }
      }

      return true;

    } catch (error) {
      console.error(`Navigation attempt ${attempt} failed:`, error);
      
      if (attempt < maxRetries) {
        const waitTime = Math.pow(2, attempt) * 3000;
        console.log(`Waiting ${waitTime}ms before retry...`);
        await randomDelay(waitTime, waitTime + 2000);
      }
    }
  }

  return false;
}

export async function closeBrowser(browser: Browser | null): Promise<void> {
  if (browser) {
    try {
      await browser.close();
      console.log('Browser closed successfully');
    } catch (error) {
      console.error('Error closing browser:', error);
    }
  }
}
