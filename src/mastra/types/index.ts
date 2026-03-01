import { z } from 'zod';

export const WorkflowInputSchema = z.object({
  service: z.string(),
  leadCount: z.number(),
});

export type WorkflowInput = z.infer<typeof WorkflowInputSchema>;

export const GeneratedAssetsSchema = z.object({
  hashtags: z.array(z.string()),
  intentKeywords: z.array(z.string()),
  exclusionKeywords: z.array(z.string()),
  clinicHandles: z.array(z.string()),
  translatedTerms: z.array(z.string()),
});

export type GeneratedAssets = z.infer<typeof GeneratedAssetsSchema>;

export const SourceTrackSchema = z.enum(['hashtag', 'clinic', 'reel']);
export type SourceTrack = z.infer<typeof SourceTrackSchema>;

export const RawCommentSchema = z.object({
  username: z.string(),
  commentText: z.string(),
  postUrl: z.string(),
  timestamp: z.string(),
  sourceTrack: SourceTrackSchema,
});

export type RawComment = z.infer<typeof RawCommentSchema>;

export const IntentScoreSchema = z.enum(['high', 'medium', 'low']);
export type IntentScore = z.infer<typeof IntentScoreSchema>;

export const LanguageSchema = z.enum(['english', 'hindi', 'gujarati', 'hinglish']);
export type Language = z.infer<typeof LanguageSchema>;

export const ScoredCommentSchema = RawCommentSchema.extend({
  intentScore: IntentScoreSchema,
  isSuratMentioned: z.boolean(),
  language: LanguageSchema,
});

export type ScoredComment = z.infer<typeof ScoredCommentSchema>;

export const EnrichedLeadSchema = ScoredCommentSchema.extend({
  fullName: z.string(),
  profileUrl: z.string(),
  bio: z.string(),
  location: z.string(),
  followerCount: z.number(),
  isIndividual: z.boolean(),
});

export type EnrichedLead = z.infer<typeof EnrichedLeadSchema>;

export const FinalLeadSchema = EnrichedLeadSchema.pick({
  username: true,
  fullName: true,
  profileUrl: true,
  bio: true,
  location: true,
  followerCount: true,
  isIndividual: true,
  intentScore: true,
  language: true,
  sourceTrack: true,
  postUrl: true,
});

export type FinalLead = z.infer<typeof FinalLeadSchema>;

export const CommentAnalysisSchema = z.object({
  intentScore: IntentScoreSchema,
  isSuratMentioned: z.boolean(),
  language: LanguageSchema,
  reasoning: z.string(),
});

export type CommentAnalysis = z.infer<typeof CommentAnalysisSchema>;

export const BioAnalysisSchema = z.object({
  isFromGujarat: z.boolean(),
  isIndividual: z.boolean(),
  language: LanguageSchema,
  extractedLocation: z.string(),
});

export type BioAnalysis = z.infer<typeof BioAnalysisSchema>;
