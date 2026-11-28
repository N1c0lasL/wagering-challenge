import { MikroORM } from '@mikro-orm/postgresql';
import { Migrator } from '@mikro-orm/migrations';
import { join } from 'node:path';

export function createOrm() {
  return MikroORM.init({
    clientUrl:
      process.env.DATABASE_URL ?? 'postgresql://wagering:wagering@localhost:5432/wagering',
    entities: [],
    discovery: { warnWhenNoEntities: false },
    extensions: [Migrator],
    migrations: {
      path: join(__dirname, 'migrations'),
      glob: '!(*.d).{js,ts}',
      transactional: true,
    },
  });
}

export type Orm = Awaited<ReturnType<typeof createOrm>>;