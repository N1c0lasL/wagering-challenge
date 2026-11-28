import { createOrm } from './database';

async function main() {
  const direction = process.argv[2];
  if (direction !== 'up' && direction !== 'down') {
    console.error('Uso: bun run src/infrastructure/migrate.ts <up|down>');
    process.exit(1);
  }

  const orm = await createOrm();
  try {
    if (direction === 'up') {
      const applied = await orm.migrator.up();
      console.log(`Migrations aplicadas: ${applied.length}`);
    } else {
      const reverted = await orm.migrator.down();
      console.log(`Migrations desfeitas: ${reverted.length}`);
    }
  } finally {
    await orm.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});