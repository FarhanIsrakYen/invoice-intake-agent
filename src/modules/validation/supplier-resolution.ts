import type { AccountingPartner } from '../accounting/accounting.contracts';
import {
  normalizeRegistrationNumber,
  normalizeSupplierName,
} from './normalization';
import {
  issue,
  type SupplierResolution,
  type ValidationIssue,
} from './validation.types';

export function resolveSupplier(
  name: string | null,
  registration: string | null,
  partners: readonly AccountingPartner[],
): SupplierResolution {
  const normalizedName = normalizeSupplierName(name);
  const normalizedRegistration = normalizeRegistrationNumber(registration);
  const byRegistration = normalizedRegistration
    ? partners.filter(
        (partner) =>
          normalizeRegistrationNumber(partner.registration_no) ===
          normalizedRegistration,
      )
    : [];
  const exactNames = normalizedName
    ? partners.filter(
        (partner) => normalizeSupplierName(partner.name) === normalizedName,
      )
    : [];
  const byName = exactNames.length
    ? exactNames
    : normalizedName
      ? partners.filter((partner) =>
          partner.aliases.some(
            (alias) => normalizeSupplierName(alias) === normalizedName,
          ),
        )
      : [];
  const issues: ValidationIssue[] = [];
  if (byRegistration.length > 1 || byName.length > 1) {
    issues.push(
      issue(
        'SUPPLIER_AMBIGUOUS',
        'supplierName',
        'Multiple suppliers match the extracted identifiers; human review is required.',
        { name, registration },
        [
          ...new Set(
            [...byRegistration, ...byName].map(
              (partner) => partner.partner_code,
            ),
          ),
        ],
      ),
    );
    return { partner: null, method: null, issues };
  }
  const regPartner = byRegistration[0];
  const namePartner = byName[0];
  if (
    regPartner &&
    namePartner &&
    regPartner.partner_code !== namePartner.partner_code
  ) {
    issues.push(
      issue(
        'SUPPLIER_IDENTIFIER_CONFLICT',
        'taxRegistrationNumber',
        'Registration number and name identify different suppliers; do not choose automatically.',
        { name, registration },
        {
          registrationPartner: regPartner.partner_code,
          namePartner: namePartner.partner_code,
        },
      ),
    );
    return { partner: null, method: null, issues };
  }
  if (normalizedRegistration && !regPartner) {
    issues.push(
      issue(
        'SUPPLIER_REGISTRATION_NOT_FOUND',
        'taxRegistrationNumber',
        'The supplied registration number is absent from the master; confirm it before using a name match.',
        registration,
      ),
    );
    return { partner: null, method: null, issues };
  }
  const partner = regPartner ?? namePartner;
  if (!partner) {
    issues.push(
      issue(
        'SUPPLIER_NOT_FOUND',
        'supplierName',
        'No deterministic supplier match; request master/source resolution outside this application.',
        { name, registration },
      ),
    );
    return { partner: null, method: null, issues };
  }
  if (regPartner && !namePartner) {
    issues.push(
      issue(
        'SUPPLIER_NAME_UNCONFIRMED',
        'supplierName',
        'The unique registration number matches, but the printed name is absent from the master names/aliases.',
        name,
        [partner.name, ...partner.aliases],
        'warning',
      ),
    );
  }
  return {
    partner: structuredClone(partner),
    method: regPartner
      ? 'registration_number'
      : exactNames.length
        ? 'name'
        : 'alias',
    issues,
  };
}
