import { sortMedia } from '../media/media-sort';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main() {
  const sourceDir = arg('--source');
  if (!sourceDir)
    throw new Error(
      'Usage: npm run media:sort -- --source <folder> [--jpg-only] [--apply] [--overwrite]',
    );
  const apply = process.argv.includes('--apply');
  const plans = await sortMedia({
    sourceDir,
    jpgOnly: process.argv.includes('--jpg-only'),
    apply,
    overwrite: process.argv.includes('--overwrite'),
  });
  for (const plan of plans) {
    const target = plan.destination ? ` -> ${plan.destination}` : '';
    console.log(
      `${apply && plan.action === 'move' ? 'moved' : plan.action} ${plan.name} (${plan.source})${target}`,
    );
  }
  console.log(
    `${apply ? 'Applied' : 'Dry run'}: ${plans.filter((plan) => plan.action === 'move').length} to move, ${plans.filter((plan) => plan.action === 'skip').length} skipped, ${plans.filter((plan) => plan.action === 'unsorted').length} without a date`,
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
