import { createWorkflow, createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { WorkflowInputSchema, GeneratedAssetsSchema, type WorkflowInput, type GeneratedAssets } from '../types/index.js';
import { generateAssetsStep } from '../steps/step1-generateAssets.js';
import { scrapeHashtagsStep } from '../steps/step2-scrapeHashtags.js';
import { scrapeClinicAccountsStep } from '../steps/step3-scrapeClinicAccounts.js';
import { scrapeReelsStep } from '../steps/step4-scrapeReels.js';
import { filterAndScoreStep } from '../steps/step5-filterAndScore.js';
import { enrichProfilesStep } from '../steps/step6-enrichProfiles.js';
import { deduplicateAndRankStep } from '../steps/step7-deduplicateAndRank.js';
import { exportCSVStep } from '../steps/step8-exportCSV.js';

const prepareScrapeInputStep = createStep({
  id: 'prepare-scrape-input',
  inputSchema: GeneratedAssetsSchema,
  outputSchema: z.object({
    hashtags: z.array(z.string()),
    clinicHandles: z.array(z.string()),
    translatedTerms: z.array(z.string()),
    intentKeywords: z.array(z.string()),
  }),
  execute: async ({ inputData }) => {
    return {
      hashtags: inputData.hashtags,
      clinicHandles: inputData.clinicHandles,
      translatedTerms: inputData.translatedTerms,
      intentKeywords: inputData.intentKeywords,
    };
  },
});

const mergeCommentsStep = createStep({
  id: 'merge-comments',
  inputSchema: z.object({
    'scrape-hashtags': z.array(z.unknown()),
    // 'scrape-clinic-accounts': z.array(z.unknown()),
    // 'scrape-reels': z.array(z.unknown()),
  }),
  outputSchema: z.array(z.unknown()),
  execute: async ({ inputData }) => {
    const hashtagComments = (inputData['scrape-hashtags'] || []) as unknown[];
    // const clinicComments = (inputData['scrape-clinic-accounts'] || []) as unknown[];
    // const reelComments = (inputData['scrape-reels'] || []) as unknown[];
    return [...hashtagComments];
  },
});

const addLeadCountStep = createStep({
  id: 'add-lead-count',
  inputSchema: z.array(z.unknown()),
  outputSchema: z.object({
    leads: z.array(z.unknown()),
    leadCount: z.number(),
  }),
  execute: async ({ inputData }) => {
    return {
      leads: inputData,
      leadCount: 10,
    };
  },
});

const addServiceNameStep = createStep({
  id: 'add-service-name',
  inputSchema: z.array(z.unknown()),
  outputSchema: z.object({
    leads: z.array(z.unknown()),
    service: z.string(),
  }),
  execute: async ({ inputData }) => {
    return {
      leads: inputData,
      service: 'dental',
    };
  },
});

export const instagramLeadWorkflow = createWorkflow({
  id: 'instagram-lead-workflow',
  inputSchema: WorkflowInputSchema,
  outputSchema: z.object({
    filePath: z.string(),
    totalLeads: z.number(),
    exportedAt: z.string(),
  }),
})
  .then(generateAssetsStep as any)
  .then(prepareScrapeInputStep as any)
  .parallel([
    scrapeHashtagsStep as any,
    // scrapeClinicAccountsStep as any,
    // scrapeReelsStep as any
  ])
  .then(mergeCommentsStep as any)
  .then(filterAndScoreStep as any)
  .then(enrichProfilesStep as any)
  .then(addLeadCountStep as any)
  .then(deduplicateAndRankStep as any)
  .then(addServiceNameStep as any)
  .then(exportCSVStep as any)
  .commit();
