import { Mastra } from '@mastra/core';
import { instagramLeadWorkflow } from './workflows/instagramLeadWorkflow.js';
import { suratLeadFilterAgent } from './agents/filterAgent.js';

export const mastra = new Mastra({
  workflows: {
    instagramLeadWorkflow,
  },
  agents: {
    suratLeadFilterAgent,
  },
});
