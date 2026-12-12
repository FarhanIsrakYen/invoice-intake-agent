import { Test } from '@nestjs/testing';
import { AccountingClient } from '../src/modules/accounting/accounting.client';
import { InvoiceValidationService } from '../src/modules/validation/validation.service';
import { textPdfReference } from './fixtures/extraction.fixtures';

describe('InvoiceValidationService master boundary', () => {
  const getPartners = jest.fn();
  const getTaxCodes = jest.fn();
  let service: InvoiceValidationService;
  beforeEach(async () => {
    getPartners.mockReset().mockResolvedValue([
      {
        partner_code: 'live-master-fixture',
        name: '株式会社山田製作所',
        aliases: [],
        registration_no: 'T1010001000101',
      },
    ]);
    getTaxCodes
      .mockReset()
      .mockResolvedValue([{ tax_code: 'master-tax', rate: 0.1, label: '10%' }]);
    const module = await Test.createTestingModule({
      providers: [
        InvoiceValidationService,
        {
          provide: AccountingClient,
          useValue: { getPartners, getTaxCodes },
        },
      ],
    }).compile();
    service = module.get(InvoiceValidationService);
  });

  it('uses fetched partner/tax codes and does not depend on Gemini or registration operations', async () => {
    const result = await service.validate({
      ...textPdfReference,
      currency: 'JPY',
    });
    expect(getPartners).toHaveBeenCalledTimes(1);
    expect(getTaxCodes).toHaveBeenCalledTimes(1);
    expect(result.payload?.partner_code).toBe('live-master-fixture');
    expect(
      result.payload?.lines.every((line) => line.tax_code === 'master-tax'),
    ).toBe(true);
  });

  it('returns a blocking result when the API master cannot be fetched instead of guessing membership', async () => {
    getPartners.mockRejectedValue(new Error('dependency unavailable'));
    const result = await service.validate(textPdfReference);
    expect(
      result.issues.filter((entry) => entry.blocksRegistration),
    ).toContainEqual(
      expect.objectContaining({
        code: 'MASTER_DATA_UNAVAILABLE',
        blocksRegistration: true,
      }),
    );
    expect(result.payload).toBeNull();
  });
});
