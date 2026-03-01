import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { EnrichedLeadSchema, type EnrichedLead } from '../types/index.js';

const intentScoreOrder: Record<string, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

// Business keywords in bio — if bio contains these, skip the lead
const BUSINESS_BIO_KEYWORDS = [
  'clinic', 'salon', 'spa', 'parlour', 'parlor', 'studio', 'academy',
  'book your appointment', 'book appointment', 'booking',
  'founder', 'owner', 'ceo', 'director',
  'services', 'we offer', 'we provide', 'our services',
  'dermatologist', 'skin clinic', 'hair clinic', 'beauty clinic',
  'chain of', 'leading', 'india\'s', 'official',
  'makeover', 'trichology', 'aesthetics',
];

function isBusinessAccount(lead: EnrichedLead): boolean {
  // Already flagged as not individual by AI
  if (!lead.isIndividual) return true;

  const bioLower = (lead.bio || '').toLowerCase();
  const usernameLower = lead.username.toLowerCase();

  // Bio contains business keywords
  if (BUSINESS_BIO_KEYWORDS.some(kw => bioLower.includes(kw))) return true;

  // Username contains business keywords
  const businessUsernamePatterns = ['clinic', 'salon', 'spa', 'studio', 'official', 'aesthetics', 'skin', 'hair', 'beauty', 'makeup', 'makeover'];
  if (businessUsernamePatterns.some(kw => usernameLower.includes(kw))) return true;

  return false;
}

function isBotAccount(lead: EnrichedLead): boolean {
  const username = lead.username.toLowerCase();

  // Pure numbers = bot
  if (/^[0-9]+$/.test(username)) return true;

  // Obvious test/temp names with no activity
  const obviousBot = ['test', 'temp', 'guest', 'xxx', 'aaa', 'zzz'];
  if (obviousBot.includes(username)) return true;

  // Comment is just a number (like count scraping artifact "551 likes", "5,367 likes")
  if (/^\d[\d,.]* likes?$/i.test(lead.commentText.trim())) return true;

  return false;
}

export const deduplicateAndRankStep = createStep({
  id: 'deduplicate-and-rank',
  inputSchema: z.object({
    leads: z.array(EnrichedLeadSchema),
    leadCount: z.number(),
  }),
  outputSchema: z.array(EnrichedLeadSchema),
  execute: async ({ inputData }: { inputData: { leads: EnrichedLead[]; leadCount: number } }): Promise<EnrichedLead[]> => {
    const { leads, leadCount } = inputData;

    console.log(`[RANK] Starting with ${leads.length} leads, target: ${leadCount}`);

    // ── Step 1: Remove scraping artifacts (like count text picked up as comments) ──
    const realComments = leads.filter(lead => {
      const text = lead.commentText.trim();
      // Skip if comment looks like a like/view count artifact
      if (/^\d[\d,.]* (likes?|views?|comments?)$/i.test(text)) return false;
      // Skip if comment is just a username mention (tag)
      if (/^@?[a-z0-9._]+$/.test(text) && text.length < 30) return false;
      // Skip if comment is just "Profile" (another scraping artifact)
      if (text.toLowerCase() === 'profile') return false;
      return true;
    });
    console.log(`[RANK] After artifact filter: ${realComments.length} leads`);

    // ── Step 2: Deduplicate by username — keep highest intent score ───────
    const usernameMap = new Map<string, EnrichedLead>();
    for (const lead of realComments) {
      const existing = usernameMap.get(lead.username);
      if (!existing) {
        usernameMap.set(lead.username, lead);
      } else {
        const existingScore = intentScoreOrder[existing.intentScore] || 0;
        const newScore = intentScoreOrder[lead.intentScore] || 0;
        if (newScore > existingScore) {
          usernameMap.set(lead.username, lead);
        }
      }
    }

    const deduped = Array.from(usernameMap.values());
    console.log(`[RANK] After deduplication: ${deduped.length} leads`);

    // ── Step 3: Remove bots ───────────────────────────────────────────────
    const notBots = deduped.filter(lead => !isBotAccount(lead));
    console.log(`[RANK] After bot filter: ${notBots.length} leads`);

    // ── Step 4: Remove businesses ─────────────────────────────────────────
    const individuals = notBots.filter(lead => !isBusinessAccount(lead));
    console.log(`[RANK] After business filter: ${individuals.length} leads`);

    // ── Step 5: Sort — intent score > Surat mentioned > recency ──────────
    const sorted = individuals.sort((a, b) => {
      const scoreA = intentScoreOrder[a.intentScore] || 0;
      const scoreB = intentScoreOrder[b.intentScore] || 0;
      if (scoreB !== scoreA) return scoreB - scoreA;

      if (a.isSuratMentioned !== b.isSuratMentioned) {
        return a.isSuratMentioned ? -1 : 1;
      }

      const dateA = new Date(a.timestamp).getTime();
      const dateB = new Date(b.timestamp).getTime();
      return dateB - dateA;
    });

    // ── Step 6: Trim to requested count ───────────────────────────────────
    const finalLeads = sorted.slice(0, leadCount);

    console.log(`[RANK] ✅ Final leads: ${finalLeads.length}`);
    const highCount = finalLeads.filter(l => l.intentScore === 'high').length;
    const medCount = finalLeads.filter(l => l.intentScore === 'medium').length;
    console.log(`[RANK]   High intent: ${highCount} | Medium intent: ${medCount}`);

    return finalLeads;
  },
});