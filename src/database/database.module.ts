import { Global, Injectable, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { DatabaseService } from './database.service';
import { databaseOptions } from './database.options';

export async function initializeDatabase(config: ConfigService): Promise<DataSource> {
  const database = new DataSource(databaseOptions(config.getOrThrow<string>('DATABASE_URL')));
  await database.initialize();
  try {
    const runner = database.createQueryRunner();
    await runner.connect();
    try {
      await runner.query("SELECT pg_advisory_lock(hashtextextended('invoice-intake:migrations', 0))");
      try {
        await database.runMigrations();
      } finally {
        await runner.query("SELECT pg_advisory_unlock(hashtextextended('invoice-intake:migrations', 0))");
      }
    } finally {
      await runner.release();
    }
    return database;
  } catch (error) {
    await database.destroy();
    throw error;
  }
}

@Injectable()
class DatabaseShutdown implements OnApplicationShutdown {
  constructor(private readonly database: DataSource) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.database.isInitialized) await this.database.destroy();
  }
}

@Global()
@Module({
  providers: [
    DatabaseService,
    { provide: DataSource, inject: [ConfigService], useFactory: initializeDatabase },
    DatabaseShutdown,
  ],
  exports: [DatabaseService, DataSource],
})
export class DatabaseModule {}
