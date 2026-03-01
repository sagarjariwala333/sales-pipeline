import { createStep } from '@mastra/core/workflows';
import { generateObject } from 'ai';
import { z } from 'zod';

import { openrouter, getOpenRouterModel } from '../utils/openRouterConfig.js';
import {
  WorkflowInputSchema,
  GeneratedAssetsSchema,
  type WorkflowInput,
  type GeneratedAssets,
} from '../types/index.js';

import { MAX_HASHTAGS } from '../utils/constants.js';

export const generateAssetsStep = createStep({
  id: 'generate-assets',
  inputSchema: WorkflowInputSchema,
  outputSchema: GeneratedAssetsSchema,

  execute: async ({
    inputData,
  }: {
    inputData: WorkflowInput;
  }): Promise<GeneratedAssets> => {
    const { service } = inputData;

    let attempt = 0;
    let lastError: unknown;

    while (attempt < 2) {
      try {
        const result = await generateObject({
          model: openrouter(getOpenRouterModel()),
          schema: GeneratedAssetsSchema,
          temperature: 0.7,
          prompt: `
You are a professional Instagram growth strategist for a ${service} located in Surat, Gujarat, India.

Generate Instagram lead generation discovery assets for the service: "${service}"

STRICT RULES:
- Return ONLY valid JSON.
- No explanations.
- No markdown.
- No extra keys.
- Follow structure exactly.
- All arrays must match required counts exactly.

Return JSON in this exact structure:

{
  "hashtags": [Exactly ${MAX_HASHTAGS} Instagram hashtags with # prefix, focused on Surat and Gujarat],
  "intentKeywords": [Exactly 10 high buying-intent keywords across English, Hindi, Gujarati],
  "exclusionKeywords": [Exactly 10 competitor/business filtering keywords],
  "clinicHandles": [20-25 realistic Surat-based Instagram handles without @],
  "translatedTerms": [Service translated into Hindi and Gujarati plus related local synonyms]
}

Additional constraints:
- Hashtags must include location-based variations (Surat, Gujarat, Adajan, Vesu, etc.)
- Intent keywords must reflect real search language (e.g., "kya rate hai", "ketla paisa", "booking karo", "price in Surat")
- Clinic handles must look realistic and local.
`,
        });

        const output = result.object;

        // Safety validations
        if (output.hashtags.length !== MAX_HASHTAGS) {
          throw new Error('Invalid hashtag count');
        }

        if (output.intentKeywords.length !== 10) {
          throw new Error('Invalid intent keyword count');
        }

        if (output.exclusionKeywords.length !== 10) {
          throw new Error('Invalid exclusion keyword count');
        }

        if (
          output.clinicHandles.length < 20 ||
          output.clinicHandles.length > 25
        ) {
          throw new Error('Invalid clinic handle count');
        }

        return output;
      } catch (error) {
        lastError = error;
        attempt++;
      }
    }

    throw new Error(
      `Failed to generate valid marketing assets after retry: ${String(
        lastError
      )}`
    );
  },
});