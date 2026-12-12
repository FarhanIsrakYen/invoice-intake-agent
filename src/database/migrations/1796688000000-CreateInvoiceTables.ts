import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateInvoiceTables1796688000000 implements MigrationInterface {
  name = 'CreateInvoiceTables1796688000000';

  async up(runner: QueryRunner): Promise<void> {
    await runner.query('CREATE SCHEMA IF NOT EXISTS invoice_intake');
    await runner.query(`CREATE TABLE invoice_intake.invoices (
      id uuid PRIMARY KEY,
      original_filename text NOT NULL,
      source_reference text NOT NULL,
      document_hash varchar(64) UNIQUE,
      extraction_result jsonb,
      draft jsonb,
      validation jsonb,
      validation_issues jsonb NOT NULL DEFAULT '[]'::jsonb,
      partner_code text,
      invoice_number text,
      status text NOT NULL CHECK (status IN (
        'RECEIVED','NEEDS_REVIEW','READY_TO_REGISTER','REGISTERING',
        'REGISTERED','DUPLICATE','FAILED','RECONCILIATION_REQUIRED'
      )),
      revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
      registration jsonb,
      duplicate_of uuid REFERENCES invoice_intake.invoices(id),
      failure_code text,
      history jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      processed_at timestamptz,
      registered_at timestamptz
    )`);
    await runner.query(
      'CREATE INDEX invoices_business_identity_idx ON invoice_intake.invoices (partner_code, invoice_number)',
    );
    await runner.query(`CREATE TABLE invoice_intake.registration_claims (
      id uuid PRIMARY KEY,
      invoice_id uuid NOT NULL UNIQUE REFERENCES invoice_intake.invoices(id),
      partner_code text NOT NULL,
      invoice_number text NOT NULL,
      in_flight boolean NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (partner_code, invoice_number)
    )`);
    await runner.query(
      'CREATE UNIQUE INDEX registration_single_in_flight_idx ON invoice_intake.registration_claims (in_flight) WHERE in_flight = true',
    );
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE invoice_intake.registration_claims');
    await runner.query('DROP TABLE invoice_intake.invoices');
    await runner.query('DROP SCHEMA invoice_intake');
  }
}
