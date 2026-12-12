import type { DataSourceOptions } from 'typeorm';
import { Invoice, RegistrationClaim } from '../modules/invoices/invoice.entity';
import { CreateInvoiceTables1796688000000 } from './migrations/1796688000000-CreateInvoiceTables';

export function databaseOptions(databaseUrl: string): DataSourceOptions {
  return {
    type: 'postgres',
    url: databaseUrl,
    schema: 'public',
    synchronize: false,
    dropSchema: false,
    migrationsRun: false,
    migrationsTableName: 'typeorm_migrations',
    migrations: [CreateInvoiceTables1796688000000],
    entities: [Invoice, RegistrationClaim],
    logging: false,
    connectTimeoutMS: 5000,
    extra: { max: 5, statement_timeout: 5000, query_timeout: 5000 },
  };
}
