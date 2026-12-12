# Invoice status and error-code reference

This document describes the current implementation: why each workflow status exists, what incidents produce it, where supporting codes are stored, and what the operator should do next. Examples explain possible outcomes; they are not claims that a new live evaluation or registration was executed.

## 1. Status, reason and API response are different things

| Item                  | Purpose                                                                    | Example                 | Storage                                                                            |
| --------------------- | -------------------------------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------- |
| Workflow status       | Current stage of a local invoice                                           | `NEEDS_REVIEW`          | `invoices.status`                                                                  |
| Failure/reason code   | Specific reason processing or registration stopped                         | `REMOTE_DUPLICATE`      | `invoices.failure_code`, exposed as CLI `failureCode`                              |
| Validation issue      | A blocking problem or visible warning, including its field and explanation | `TOTAL_AMOUNT_MISMATCH` | `invoices.validation_issues`                                                       |
| Accounting error code | Code returned in a validated accounting API error envelope                 | `DUPLICATE_INVOICE`     | For a POST rejection: `registration.code`, `failure_code` and a registration issue |
| HTTP status           | Transport response from the accounting API                                 | `409`                   | Available on typed client errors; not saved as a dedicated invoice column          |
| Reconciliation reason | Finding from checking an uncertain submission                              | `NO_REMOTE_RECORD_YET`  | `registration.reconciliation.reason`                                               |
| CLI guard error       | A command was refused or could not proceed safely                          | `STALE_REVISION`        | Printed by the CLI; does not necessarily change the stored invoice                 |

`REMOTE_DUPLICATE` and `BUSINESS_DUPLICATE` are reasons under the single workflow status `DUPLICATE`. Neither is an official accounting API error code. `exactDocumentDuplicate` is a CLI result flag, not a status.

## 2. Where accounting responses are stored

For a successful registration, the accounting API returns a summary including `accounting_id`. The app saves that summary under `invoices.registration.confirmed`:

```json
{
  "status": "REGISTERED",
  "registration": {
    "outcome": "confirmed",
    "confirmed": {
      "accounting_id": "ACC-0001"
    }
  }
}
```

This is an abbreviated illustration. The actual registration object also contains the attempt ID, revision, registration payload/hash and timing. `registered_at` records confirmed completion. CLI summaries expose the nested accounting ID as `accountingId`.

For a validated POST rejection, the original accounting code is saved under `registration.code`, copied to `failure_code`, and recorded in a registration issue. For example, a real `409` response produces `DUPLICATE` with reason `DUPLICATE_INVOICE`.

The preflight GET path behaves differently: a lookup failure is mapped to the internal `REMOTE_PREFLIGHT_FAILED` reason. If GET finds an existing record, the app records `REMOTE_DUPLICATE` without sending POST. These are local findings, not fabricated API `409` responses.

Raw API error messages, details and complete error envelopes are validated but not persisted. The client keeps safe typed metadata. Confirmed summaries and reconciliation matches are retained; the API does not return complete line items or currency in these summaries.

## 3. Workflow statuses

### RECEIVED

**Purpose:** identify an accepted local intake record whose extraction/validation has not completed. It normally starts at revision 1.

**When it occurs:** the row is committed before extraction. It also remains here if the command terminates during extraction or before validation commits. A successful extraction checkpoint can exist while the status is still `RECEIVED`.

**Example incident:** the process stops while reading invoice05 with Gemini. The row survives, with or without a saved extraction result depending on when it stopped.

**Next action:** rerun the same `process` or `process-directory` command. The app resumes on the same ID, reusing saved extraction evidence or extracting again if no result was committed. A matching file hash permits recovery from another accessible path. There is no automatic background restart. Registration has not started.

If another worker still owns the document session lock, the new command returns `INVOICE_PROCESSING_IN_PROGRESS`. Cancelling `docker compose exec -T` may leave that worker alive. Use interactive `docker compose exec app ...` so Ctrl+C reaches Node. Do not delete a live worker's lock or invoice.

### NEEDS_REVIEW

**Purpose:** record an invoice that was not registered because of a source, validation, accounting business or registration-gate problem.

**When it occurs:** validation finds blocking issues, registration revalidation finds blocking issues, the registration gate is busy, or the API definitively rejects a POST for a business issue other than duplication. Local duplicate detection can take precedence and produce `DUPLICATE` even when other issues also exist.

**Example incidents:** missing line units; an unresolved supplier; ambiguous bank-change handwriting; or invoice09's printed total147497 conflicting with subtotal134088 plus tax13408, if those source amounts are extracted correctly.

**Next action:** check the original document and the problems shown in `/review` or CLI validation output. Obtain supplier/master clarification outside the app. The application exposes no correction or approval actions; blocking issues cannot be waived. This record has no outgoing status transition: resubmitting identical bytes returns its saved status, even after an external fix. A corrected document with different bytes is new intake and must pass validation and duplicate checks.

### READY_TO_REGISTER

**Purpose:** transient preparation for automatic registration after validation passes.

**When it occurs:** processing produces an unblocked payload. Processing proceeds immediately through fresh source/master checks, duplicate checks and a durable registration claim. An interrupted record can resume when the same document is processed again.

**Next action:** check status. If processing was interrupted, rerun the same processing command; no user approval is required.

### REGISTERING

**Purpose:** record a durable registration attempt before remote preflight or POST begins.

**When it occurs:** automatic registration commits the payload and a registration claim. No database transaction remains open across the HTTP calls.

**Example incidents:** the remote preflight is in progress; POST is waiting for a response; or the process crashes after committing the attempt but before completing its outcome.

**Next action:** let an active request finish. If a worker has stopped, use `reconcile` after the minimum age: configured accounting timeout plus five seconds, measured from the attempt start. Earlier reconciliation returns `REGISTRATION_STILL_IN_PROGRESS`.

Do not assume POST was sent merely because status is `REGISTERING`; inspect `registration.postStartedAt`. Equally, a crash does not prove it was never sent. Do not clear the claim or repost automatically.

### REGISTERED

**Purpose:** record confirmed accounting registration.

**When it occurs:** a valid successful POST summary is committed locally, or an operator independently confirms the full record and resolves an uncertain attempt as registered.

**Example incident:** the accounting API returns an ID such as `ACC-0001`, and the app saves the confirmation. After manual resolution, the outcome is `manually_confirmed` rather than `confirmed`.

**Next action:** retain the receipt and audit trail; do not resubmit. This is terminal in the current state machine. Registration does not execute payment or guarantee the extraction is error-free.

The Python API is memory-only. A later restart can remove its remote record while PostgreSQL retains a historical confirmation. That discrepancy is not permission for automatic reposting.

### DUPLICATE

**Purpose:** block an identity already represented locally, reserved by a registration claim, or present in accounting.

**When it occurs:** one of the following is detected:

| Reason               | Trigger                                                                              | POST sent for this attempt?           |
| -------------------- | ------------------------------------------------------------------------------------ | ------------------------------------- |
| `BUSINESS_DUPLICATE` | Matching local supplier/invoice number, or an existing claim reserving that identity | No                                    |
| `REMOTE_DUPLICATE`   | Preflight GET finds one or more matching remote supplier/invoice-number records      | No                                    |
| `DUPLICATE_INVOICE`  | The accounting API returns its official409 rejection                                 | Yes; the current attempt was rejected |

**Example incident:** invoice07 shares invoice01's supplier and invoice number despite different file bytes. Alternatively, local history has been cleared while the accounting API still contains the invoice.

**Next action:** inspect the completed claim owner and available accounting evidence. Unclaimed drafts do not establish canonical business duplicates. In-flight reservations return `REGISTRATION_GATE_BUSY` without a duplicate link, because the owner may still fail and release the claim. Identity equality does not prove complete line/amount equality. Historical completed reservations remain.

An identical file submission is different: completed or blocked records are returned with `exactDocumentDuplicate: true` and preserve their status, which could be `REGISTERED` or `NEEDS_REVIEW` rather than `DUPLICATE`. Interrupted `RECEIVED` records resume processing. Interrupted `READY_TO_REGISTER` records resume automatic registration with fresh source/master checks; exact-byte reuse does not prevent that recovery.

### FAILED

**Purpose:** record a definite processing/submission failure or an explicit resolution confirming no registration.

**When it occurs:** the source cannot be read safely, extraction returns a failure, extracted document metadata disagrees with the received hash, remote preflight fails, a POST is definitively rejected for authentication/request shape, or an operator confirms an uncertain attempt was not registered and the request has finished.

**Example incidents:** `MISSING_API_KEY`, `TIMEOUT` during extraction, `SIGNATURE_MISMATCH`, `REMOTE_PREFLIGHT_FAILED`, or `UNAUTHORIZED` from a validated POST rejection. An extraction timeout and an accounting POST timeout have different consequences; see the next status.

**Next action:** inspect `failureCode`, extraction attempts, validation issues and registration outcome. Investigate the source, configuration or accounting problem outside the app. Reprocessing the same valid file hash returns the existing failed record; automatic resumption covers interrupted `RECEIVED` and `READY_TO_REGISTER` records. A generic CLI exception can also leave a resumable `RECEIVED` row rather than producing `FAILED`.

### RECONCILIATION_REQUIRED

**Purpose:** prevent a second POST when the first attempt may have succeeded.

**When it occurs:** accounting POST times out, suffers a network/protocol/unexpected HTTP failure, returns an untrustworthy acknowledgement, or succeeds remotely but its local confirmation cannot be committed. Reconciliation of stale `REGISTERING` records also enters this state conservatively.

**Example incident:** accounting accepts an invoice, but the response is lost. Retrying could submit it again. A valid201 followed by a local commit failure is also uncertain locally.

**Next action:** inspect the saved attempt and run `reconcile`. A summary match cannot prove full line-level equality, and no GET match cannot prove an earlier request has finished. Retain the durable gate until an operator independently establishes the full outcome and uses the appropriate explicit confirmation command. Manual registered resolution leads to `REGISTERED`; confirmed absence/completion leads to `FAILED`. Neither decision posts an invoice.

## 4. Allowed status transitions

These are the transitions accepted by the current state machine. Some are guard-level allowances; not every edge is a separate CLI command. Resuming `RECEIVED` keeps that status until processing finishes, and records a history event rather than incrementing the revision merely for retrying.

| From                      | Allowed next statuses                                                          |
| ------------------------- | ------------------------------------------------------------------------------ |
| `RECEIVED`                | `NEEDS_REVIEW`, `READY_TO_REGISTER`, `FAILED`, `DUPLICATE`                     |
| `NEEDS_REVIEW`            | No outgoing transitions                                                        |
| `READY_TO_REGISTER`       | `NEEDS_REVIEW`, `READY_TO_REGISTER`, `REGISTERING`, `FAILED`, `DUPLICATE`      |
| `REGISTERING`             | `REGISTERED`, `DUPLICATE`, `FAILED`, `NEEDS_REVIEW`, `RECONCILIATION_REQUIRED` |
| `REGISTERED`              | None                                                                           |
| `DUPLICATE`               | No outgoing transitions                                                        |
| `FAILED`                  | No outgoing transitions                                                        |
| `RECONCILIATION_REQUIRED` | `REGISTERED`, `FAILED`, `RECONCILIATION_REQUIRED`                              |

## 5. Official accounting API codes

| Code                         | HTTP | Meaning and handling                                                                                                                                                                                        |
| ---------------------------- | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UNAUTHORIZED`               | 401  | Invalid/missing API key. A validated POST rejection leads to `FAILED`; a preflight failure is mapped to `REMOTE_PREFLIGHT_FAILED`. Investigate access failures outside the app.                             |
| `PARTNER_NOT_FOUND`          | 400  | Supplier is absent from the master. A POST rejection leads to `NEEDS_REVIEW`; supplier onboarding is outside this API.                                                                                      |
| `UNKNOWN_TAX_CODE`           | 400  | Tax code is absent from the master. Confirm the source/master mapping; do not invent a code.                                                                                                                |
| `DUE_DATE_BEFORE_ISSUE_DATE` | 400  | Due date precedes issue date. Confirm dates against the source.                                                                                                                                             |
| `DUPLICATE_INVOICE`          | 409  | Supplier/number is already registered. Mark `DUPLICATE`; do not change identity to evade it.                                                                                                                |
| `AMOUNT_MISMATCH`            | 422  | Submitted subtotal, tax or total disagrees with API calculations. Mark `NEEDS_REVIEW`; do not auto-balance.                                                                                                 |
| `VALIDATION_ERROR`           | 422  | The API rejected request shape/types/formats. A validated API business rejection leads to `NEEDS_REVIEW`. A locally rejected transport contract instead uses `INVALID_REQUEST` and `FAILED` without a POST. |

Successful POST returns201; GET returns200. The supplied server also uses404 `NOT_FOUND` for unknown endpoints. `NOT_FOUND` is not an invoice status and is outside the client's accepted accounting error-code union; such an unexpected response is treated as an infrastructure/protocol failure. An unexpected POST response is conservatively uncertain.

## 6. Other registration and reconciliation reasons

| Code                                                         | Incident / purpose                                                                                                                                                                                                                 |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `REMOTE_PREFLIGHT_FAILED`                                    | Remote duplicate GET failed. This attempt did not POST; status becomes `FAILED`.                                                                                                                                                   |
| `INVALID_REQUEST`                                            | Local accounting payload shape check failed. No POST; status becomes `FAILED`.                                                                                                                                                     |
| `DOCUMENT_CHANGED`                                           | Extraction result's document hash differs from received bytes; status becomes `FAILED`. Different from loader `FILE_CHANGED` below.                                                                                                |
| `POST_TIMEOUT`, `POST_NETWORK`, `POST_HTTP`, `POST_PROTOCOL` | Possible POST without a trustworthy acknowledgement; preserve the claim and reconcile.                                                                                                                                             |
| `POST_OUTCOME_UNKNOWN`                                       | Unexpected POST exception with no definitive outcome; reconcile.                                                                                                                                                                   |
| `CONFIRMED_RESPONSE_NOT_COMMITTED`                           | Received a valid success response but failed to save it locally; retain the durable attempt and reconcile.                                                                                                                         |
| `MANUALLY_CONFIRMED_NOT_REGISTERED`                          | Operator independently confirmed request completion and absence; status becomes `FAILED` and the attempt claim is released.                                                                                                        |
| `REGISTRATION_GATE_BUSY`                                     | Another attempt holds an in-flight gate or the identity is already reserved by this invoice. The new attempt sends no POST and saves `NEEDS_REVIEW`, a failure code and a blocking registration issue. No automatic retry follows. |
| `SOURCE_DOCUMENT_UNAVAILABLE_OR_CHANGED`                     | Source verification fails before registration. The invoice becomes `FAILED` with a blocking document issue. The same code returned by source preview refuses the preview without changing the invoice status.                      |

`registration.reconciliation.reason` provides more detail while keeping status `RECONCILIATION_REQUIRED`:

| Reason                                    | Meaning                                                                                |
| ----------------------------------------- | -------------------------------------------------------------------------------------- |
| `REMOTE_LOOKUP_FAILED`                    | Could not inspect remote records.                                                      |
| `NO_REMOTE_RECORD_YET`                    | GET found no match; absence alone does not authorize retry.                            |
| `MULTIPLE_REMOTE_MATCHES`                 | More than one record shares the identity; investigate.                                 |
| `SUMMARY_MATCH_ONLY_FULL_RECORD_UNPROVEN` | One summary agrees on available fields, but complete record equality remains unproven. |
| `REMOTE_SUMMARY_CONFLICT`                 | Matching identity has conflicting summary fields.                                      |
