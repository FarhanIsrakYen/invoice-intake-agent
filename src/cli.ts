import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { parseArgs } from 'node:util';
import { AppModule } from './app.module';
import {
  InvoicesService,
  type OperatorAction,
} from './modules/invoices/invoices.service';
import { InvoiceWorkflowError } from './modules/invoices/invoice.types';
import type { Invoice } from './modules/invoices/invoice.entity';

export function invoiceSummary(row: Invoice) {
  return {
    id: row.id,
    filename: row.originalFilename,
    sha256: row.documentHash,
    status: row.status,
    revision: row.revision,
    partnerCode: row.partnerCode,
    invoiceNumber: row.invoiceNumber,
    blockingIssues: row.validationIssues
      .filter((entry) => entry.blocksRegistration)
      .map((entry) => entry.code),
    failureCode: row.failureCode,
    duplicateOf: row.duplicateOf,
    accountingId: row.registration?.confirmed?.accounting_id ?? null,
  };
}
export async function runInvoiceCli(
  args = process.argv.slice(2),
): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      revision: { type: 'string' },
      by: { type: 'string' },
      reference: { type: 'string' },
      section: { type: 'string', default: 'summary' },
      help: { type: 'boolean', default: false },
      'accounting-id': { type: 'string' },
      'confirm-full-record': { type: 'boolean' },
      'confirm-request-finished-and-absent': { type: 'boolean' },
    },
  });
  const [command, target] = positionals;
  if (values.help || command === 'help') {
    console.log(`Usage: invoice <command> [target] [options]
process <file> | process-directory <directory>
  Valid invoices register automatically; blocked invoices retain their reasons.
list | show <id> --section summary|extraction|draft|validation|registration|history|all
reconcile <id>
confirm-registered <id> --revision N --by NAME --reference REF --accounting-id ID --confirm-full-record
confirm-not-registered <id> --revision N --by NAME --reference REF --confirm-request-finished-and-absent`);
    return;
  }
  if (!command) throw new InvoiceWorkflowError('COMMAND_REQUIRED');
  if (
    ![
      'process',
      'process-directory',
      'list',
      'show',
      'reconcile',
      'confirm-registered',
      'confirm-not-registered',
    ].includes(command)
  )
    throw new InvoiceWorkflowError('UNKNOWN_COMMAND');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  try {
    const service = app.get(InvoicesService);
    const action: OperatorAction = {
      revision: Number(values.revision),
      by: values.by ?? '',
      reference: values.reference ?? '',
    };
    if (command === 'list') {
      console.log(
        JSON.stringify((await service.list()).map(invoiceSummary), null, 2),
      );
      return;
    }
    if (command === 'process-directory') {
      for (const result of await service.processDirectory(
        target ?? 'invoices',
      )) {
        console.log(
          JSON.stringify({
            ...invoiceSummary(result.invoice),
            exactDocumentDuplicate: result.exactDocumentDuplicate,
          }),
        );
      }
      return;
    }
    if (!target) throw new InvoiceWorkflowError('TARGET_REQUIRED');
    if (command === 'process') {
      const result = await service.process(target);
      console.log(
        JSON.stringify({
          ...invoiceSummary(result.invoice),
          exactDocumentDuplicate: result.exactDocumentDuplicate,
        }),
      );
      return;
    }
    if (command === 'show') {
      const row = await service.get(target);
      // Explicit local review output; never emitted as a background application log.
      const sections: Record<string, unknown> = {
        summary: invoiceSummary(row),
        extraction: {
          raw: row.extractionResult?.rawExtraction ?? null,
          run: row.extractionResult,
        },
        draft: row.draft,
        validation: {
          normalized: row.validation?.normalized ?? null,
          result: row.validation,
          issues: row.validationIssues,
        },
        registration: {
          result: row.registration,
          status: row.status,
        },
        history: row.history,
        all: row,
      };
      if (!(values.section in sections))
        throw new InvoiceWorkflowError('UNKNOWN_SECTION');
      console.log(JSON.stringify(sections[values.section], null, 2));
      return;
    }
    let row: Invoice;
    if (command === 'reconcile') row = await service.reconcile(target);
    else if (command === 'confirm-registered') {
      if (!values['confirm-full-record'] || !values['accounting-id'])
        throw new InvoiceWorkflowError('FULL_RECORD_ATTESTATION_REQUIRED');
      row = await service.resolve(
        target,
        action,
        'registered',
        values['accounting-id'],
      );
    } else if (command === 'confirm-not-registered') {
      if (!values['confirm-request-finished-and-absent'])
        throw new InvoiceWorkflowError(
          'REMOTE_COMPLETION_AND_ABSENCE_ATTESTATION_REQUIRED',
        );
      row = await service.resolve(target, action, 'not_registered');
    } else throw new InvoiceWorkflowError('UNKNOWN_COMMAND');
    console.log(JSON.stringify(invoiceSummary(row)));
  } finally {
    await app.close();
  }
}
export function invoiceCliError(error: unknown): void {
  console.error(
    error instanceof InvoiceWorkflowError
      ? error.message
      : 'Invoice command failed; inspect service availability, configuration and stored state.',
  );
  process.exitCode = 1;
}
if (require.main === module) void runInvoiceCli().catch(invoiceCliError);
