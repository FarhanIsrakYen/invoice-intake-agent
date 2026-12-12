import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ExtractedInvoice } from '../extraction/extraction.schema';
import type { ExtractionResult } from '../extraction/extraction.types';
import type {
  InvoiceValidationResult,
  ValidationIssue,
} from '../validation/validation.types';
import type { RegistrationResult } from './invoice.types';
import type { InvoiceStatus } from './invoice.enum';

@Entity({ schema: 'invoice_intake', name: 'invoices' })
export class Invoice {
  @PrimaryColumn('uuid') id!: string;
  @Column({ name: 'original_filename', type: 'text' })
  originalFilename!: string;
  @Column({ name: 'source_reference', type: 'text' }) sourceReference!: string;
  @Column({
    name: 'document_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  documentHash!: string | null;
  @Column({ name: 'extraction_result', type: 'jsonb', nullable: true })
  extractionResult!: ExtractionResult | null;
  @Column({ type: 'jsonb', nullable: true }) draft!: ExtractedInvoice | null;
  @Column({ type: 'jsonb', nullable: true })
  validation!: Omit<InvoiceValidationResult, 'issues'> | null;
  @Column({
    name: 'validation_issues',
    type: 'jsonb',
    default: () => "'[]'::jsonb",
  })
  validationIssues!: ValidationIssue[];
  @Column({ name: 'partner_code', type: 'text', nullable: true }) partnerCode!:
    string | null;
  @Column({ name: 'invoice_number', type: 'text', nullable: true })
  invoiceNumber!: string | null;
  @Column({ type: 'text' }) status!: InvoiceStatus;
  @Column({ type: 'integer', default: 1 }) revision!: number;
  @Column({ type: 'jsonb', nullable: true })
  registration!: RegistrationResult | null;
  @Column({ name: 'duplicate_of', type: 'uuid', nullable: true }) duplicateOf!:
    string | null;
  @Column({ name: 'failure_code', type: 'text', nullable: true }) failureCode!:
    string | null;
  @Column({ type: 'jsonb', default: () => "'[]'::jsonb" }) history!: Array<
    Record<string, unknown>
  >;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
  @Column({ name: 'processed_at', type: 'timestamptz', nullable: true })
  processedAt!: Date | null;
  @Column({ name: 'registered_at', type: 'timestamptz', nullable: true })
  registeredAt!: Date | null;
}

@Entity({ schema: 'invoice_intake', name: 'registration_claims' })
export class RegistrationClaim {
  @PrimaryColumn('uuid') id!: string;
  @Column({ name: 'invoice_id', type: 'uuid' }) invoiceId!: string;
  @Column({ name: 'partner_code', type: 'text' }) partnerCode!: string;
  @Column({ name: 'invoice_number', type: 'text' }) invoiceNumber!: string;
  @Column({ name: 'in_flight', type: 'boolean' }) inFlight!: boolean;
  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
