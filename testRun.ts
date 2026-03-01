import { mastra } from './src/mastra/index.js';

async function runWorkflow() {
  console.log('=== Starting Instagram Lead Workflow ===\n');

  const input = {
    service: 'mole removal',
    leadCount: 10,
  };

  console.log('Input:', JSON.stringify(input, null, 2));
  console.log('\n--- Starting workflow ---\n');

  try {
    const workflow = mastra.getWorkflow('instagramLeadWorkflow');
    const run = await workflow.createRun();
    const result = await run.start({ inputData: input });

    console.log('\n=== Workflow Completed ===');
    console.log('Status:', (result as { status?: string }).status);
    console.log('Full result:', JSON.stringify(result, null, 2));

    const output = (result as { result?: { filePath: string; totalLeads: number; exportedAt: string } }).result;
    if (output) {
      console.log('\nCSV file saved to:', output.filePath);
      console.log('Total leads exported:', output.totalLeads);
      console.log('Exported at:', output.exportedAt);
    }
  } catch (error) {
    console.error('\n=== Workflow Failed ===');
    
    if (error instanceof Error) {
      console.error('Error message:', error.message);
      
      const errorObj = error as { stepId?: string; details?: unknown };
      if (errorObj.stepId) {
        console.error('Failed at step:', errorObj.stepId);
      }
      if (errorObj.details) {
        console.error('Step details:', errorObj.details);
      }
      
      console.error('\nFull error stack:');
      console.error(error.stack);
    } else {
      console.error('Unknown error:', error);
    }
    
    process.exit(1);
  }
}

runWorkflow();
