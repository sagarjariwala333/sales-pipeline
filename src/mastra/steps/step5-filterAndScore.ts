import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { generateObject } from 'ai';
import { openrouter, getOpenRouterModel } from '../utils/openRouterConfig.js';
import { RawCommentSchema, ScoredCommentSchema, CommentAnalysisSchema, type RawComment, type ScoredComment } from '../types/index.js';
import { CHUNK_SIZE, PARALLEL_CALLS } from '../utils/constants.js';

export const filterAndScoreStep = createStep({
  id: 'filter-and-score',
  inputSchema: z.array(RawCommentSchema),
  outputSchema: z.array(ScoredCommentSchema),
  execute: async ({ inputData }: { inputData: RawComment[] }): Promise<ScoredComment[]> => {
    const allComments = inputData;
    console.log(`[FILTER] ${allComments.length} comments to analyze`);

    // Split into chunks of 100
    const chunks: RawComment[][] = [];
    for (let i = 0; i < allComments.length; i += CHUNK_SIZE) {
      chunks.push(allComments.slice(i, i + CHUNK_SIZE));
    }

    console.log(`[FILTER] ${chunks.length} chunk(s) — running ${PARALLEL_CALLS} in parallel`);

    // Process one chunk via LLM
    const processChunk = async (chunk: RawComment[], chunkIndex: number): Promise<ScoredComment[]> => {
      const commentsText = chunk
        .map((c, i) => `${i + 1}. @${c.username}: ${c.commentText}`)
        .join('\n');

      console.log(`[FILTER] Chunk ${chunkIndex + 1} started (${chunk.length} comments)`);

      const result = await generateObject({
        model: openrouter(getOpenRouterModel()),
        schema: z.object({
          results: z.array(CommentAnalysisSchema),
        }),
        prompt: `You are an Instagram comment analyzer for a skincare/cosmetology clinic lead generation pipeline in Surat, Gujarat, India.

Analyze ALL ${chunk.length} comments below and score each one.

**Intent Score rules:**
- "high": asking about price/cost, booking, location, clinic name, availability, recommendations
- "medium": expressing interest, mentioning a skin problem, asking general questions about treatment
- "low": generic emoji, compliment, unrelated, spam, or business promotional comment

**isSuratMentioned:** true if comment contains Surat, Adajan, Vesu, Citylight, Piplod, Navsari, Gujarat, or any Gujarat city/area name

**language:**
- "english": pure English
- "hindi": Hindi script or clear Hindi words
- "gujarati": Gujarati script or clear Gujarati words
- "hinglish": mix of Hindi/Gujarati + English

Comments:
${commentsText}

Return results array with EXACTLY ${chunk.length} items in the same order as the comments above.`,
      });

      const analyses = result.object.results;
      if (!analyses || analyses.length === 0) {
        console.warn(`[FILTER] Chunk ${chunkIndex + 1}: empty response`);
        return [];
      }

      const scored: ScoredComment[] = [];
      for (let i = 0; i < chunk.length; i++) {
        const comment = chunk[i];
        const analysis = analyses[i];
        if (!analysis) continue;

        scored.push({
          username: comment.username,
          commentText: comment.commentText,
          postUrl: comment.postUrl,
          timestamp: comment.timestamp,
          sourceTrack: comment.sourceTrack,
          intentScore: analysis.intentScore,
          isSuratMentioned: analysis.isSuratMentioned,
          language: analysis.language,
        });
      }

      console.log(`[FILTER] Chunk ${chunkIndex + 1} done — ${scored.length} scored`);
      return scored;
    };

    // Run chunks in parallel batches of PARALLEL_CALLS
    const scoredComments: ScoredComment[] = [];

    for (let i = 0; i < chunks.length; i += PARALLEL_CALLS) {
      const parallelBatch = chunks.slice(i, i + PARALLEL_CALLS);
      console.log(`[FILTER] Running parallel batch: chunks ${i + 1}–${i + parallelBatch.length}`);

      const results = await Promise.allSettled(
        parallelBatch.map((chunk, j) => processChunk(chunk, i + j))
      );

      for (const res of results) {
        if (res.status === 'fulfilled') {
          scoredComments.push(...res.value);
        } else {
          console.error(`[FILTER] A parallel chunk failed:`, res.reason);
        }
      }
    }

    console.log(`[FILTER] Scored: ${scoredComments.length} comments`);

    // Filter: keep only high/medium intent + isSuratMentioned (LLM decides, no hardcoded terms)
    const filteredComments = scoredComments.filter((comment) => {
      if (comment.intentScore === 'low') return false;
      if (!comment.isSuratMentioned) return false;
      return true;
    });

    console.log(`[FILTER] ✅ Final leads (high/medium intent + Surat): ${filteredComments.length}`);
    return filteredComments;
  },
});