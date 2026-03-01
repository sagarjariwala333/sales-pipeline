import { createOpenAI } from '@ai-sdk/openai';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';

const getModelName = (): string => {
  const model = process.env.OPENROUTER_MODEL;
  if (!model) {
    console.warn('OPENROUTER_MODEL not set in .env, using default: openai/gpt-4o-mini');
    return 'openai/gpt-4o-mini';
  }
  return model;
};

export const openrouter = createOpenAI({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: process.env.OPENROUTER_API_KEY,
});

export const getOpenRouterModel = () => getModelName();

export const openrouterProvider = createOpenRouter({
  apiKey: process.env.OPENROUTER_API_KEY,
});
