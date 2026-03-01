import { createStep } from '@mastra/core/workflows';
import { z } from 'zod';
import { writeFile } from 'fs/promises';
import { join } from 'path';
import { EnrichedLeadSchema, type EnrichedLead } from '../types/index.js';

const outputSchema = z.object({
  filePath: z.string(),
  totalLeads: z.number(),
  exportedAt: z.string(),
});

export const exportCSVStep = createStep({
  id: 'export-csv',
  inputSchema: z.object({
    leads: z.array(EnrichedLeadSchema),
    service: z.string(),
  }),
  outputSchema: outputSchema,
  execute: async ({ inputData }: { inputData: { leads: EnrichedLead[]; service: string } }): Promise<z.infer<typeof outputSchema>> => {
    const { leads, service } = inputData;

    const now = new Date();
    const dateStr = now.toISOString().replace(/[-:]/g, '').split('.')[0].replace('T', '_');
    const sanitizedService = service.toLowerCase().replace(/[^a-z0-9]/g, '_');
    const filename = `surat_leads_${sanitizedService}_${dateStr}.csv`;
    const filePath = join(process.cwd(), 'output', filename);

    const headers = [
      'Username',
      'Full Name',
      'Profile URL',
      'Bio',
      'Location',
      'Service Interest',
      'Their Comment',
      'Intent Score',
      'Source Track',
      'Comment Date',
      'Language',
      'Follower Count',
    ];

    const escapeCSV = (value: string | number): string => {
      const str = String(value);
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    const rows = leads.map((lead) => [
      escapeCSV(lead.username),
      escapeCSV(lead.fullName),
      escapeCSV(lead.profileUrl),
      escapeCSV(lead.bio),
      escapeCSV(lead.location),
      escapeCSV(service),
      escapeCSV(lead.commentText),
      escapeCSV(lead.intentScore),
      escapeCSV(lead.sourceTrack),
      escapeCSV(lead.timestamp),
      escapeCSV(lead.language),
      escapeCSV(lead.followerCount),
    ]);

    const csvContent = [
      headers.join(','),
      ...rows.map((row) => row.join(',')),
    ].join('\n');

    await writeFile(filePath, csvContent, 'utf-8');

    const highIntent = leads.filter((l) => l.intentScore === 'high').length;
    const mediumIntent = leads.filter((l) => l.intentScore === 'medium').length;

    const hashtagSource = leads.filter((l) => l.sourceTrack === 'hashtag').length;
    const clinicSource = leads.filter((l) => l.sourceTrack === 'clinic').length;
    const reelSource = leads.filter((l) => l.sourceTrack === 'reel').length;

    console.log('=== CSV Export Summary ===');
    console.log(`Total leads exported: ${leads.length}`);
    console.log(`By Intent Score: High=${highIntent}, Medium=${mediumIntent}`);
    console.log(`By Source Track: Hashtag=${hashtagSource}, Clinic=${clinicSource}, Reel=${reelSource}`);
    console.log(`File saved to: ${filePath}`);

    return {
      filePath,
      totalLeads: leads.length,
      exportedAt: now.toISOString(),
    };
  },
});
