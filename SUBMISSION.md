# Submission

- Name: Farhan Israk Yen
- Submission date (YYYY-MM-DD): 2026-12-12
- Hours actually spent: About 7 hours 50 minutes
- Repository / how to run it: https://github.com/FarhanIsrakYen/invoice-intake-agent.git
. In order to run this -
  - at first put the Gemini key(attached with the email. Not able to provide it here because of github restrictions) in `.env`
  - run `docker compose up --build -d --wait`
  - then `docker compose exec app node dist/cli.js process-directory invoices`. Results are visible at http://localhost:3000/review. Details in README.md. **Demo (3 minutes or less):** [FILL IN: video link, or screenshots in `docs/screenshots/`].

## 1. Understanding the request

**The problem the client described:** accounting staff type supplier invoices into the accounting system by hand, month-end means overtime, and last month a typo almost caused the same invoice to be paid twice.

**The problem I set out to solve:** not typing speed, but registering invoices quickly *without ever registering a wrong or a duplicate one*. A tool that types fast but sometimes posts a wrong amount makes the situation worse, because nobody would be checking any more. So the rule I designed around is: **an invoice is registered automatically only if every check passes; anything else stays unregistered, with the reason visible to a person.** The tool registers invoices, not payments, and it never changes bank details.

**How I got there:** before writing code I read the accounting API contract and source, listed every rule an invoice must satisfy, and checked all 12 sample invoices against that list. That produced 11 gaps (for example era dates, a discount shown as △, a total that is one yen off, an unknown supplier, a duplicate scan) and a 10-step build plan with a check for each step. It is in `Invoice-Intake-Planning-Notes.docx` in the repository.

## 2. What you would have asked the client

| What you wanted to ask | The assumption you made | Why |
|---|---|---|
| Should clean invoices register automatically, or does a person approve each one? | Invoices that pass every check register automatically; the rest are held. | The CEO wants less typing. The checks decide, not the model's confidence. |
| What counts as a duplicate? | Same supplier and same invoice number (the API's own identity), plus identical file bytes for re-uploads. | A fuzzy match could merge two different invoices. |
| What if the printed totals do not add up? | Block it. Never correct the number. | Changing a printed amount hides a real supplier error. |
| What if no currency is printed? | Treat as JPY only when the invoice is clearly Japanese (supplier, registration number, consumption tax). Any other currency is blocked. | The API only accepts JPY and all samples are yen. |
| What about handwriting on an invoice? | Handwriting that touches a date, an amount or payment details blocks the invoice. A receipt stamp is kept as a note. | A handwritten change may be an agreement nobody has approved. |
| Who adds new suppliers, and who corrects blocked invoices? | Accounting does, outside this tool. | The API has no way to create suppliers. Retention and access rules were not specified. |
| How many invoices per month? | About 1,000, for the cost estimate. | Not stated. |

## 3. Scoping decisions

**What you built**

A NestJS (TypeScript) pipeline run from a command line, with a read-only status page:

- Extraction with Gemini, sending the original PDF or JPG, plus the PDF's own table text for Japanese PDFs.
- Normalization in code (era dates, yen amounts, signed discounts, tax codes), then deterministic checks: line and total arithmetic with the API's round-down tax rule, supplier match, duplicates, handwriting.
- Automatic registration of invoices that pass, with a database claim written before each POST so the same invoice cannot be posted twice.
- PostgreSQL for the original model output, the validation result and registration claims; Docker Compose for a one-command start.
- **Low-confidence handling and cost estimate** (the two optional items I chose): anything the model marks uncertain, any source gap and any handwriting on a date, amount or payment detail blocks registration instead of relying on the model's own confidence; the cost and speed estimate in section 7 comes from measured usage.
- Tests: 201 unit tests, 24 integration tests against real PostgreSQL and the unchanged accounting API (Gemini mocked), and 5 PDF tests.

**What you left out, and why**

- **A screen to correct and approve blocked invoices.** The status page is read-only, so a blocked invoice cannot be fixed or retried inside the tool. This is the biggest gap: 3 of the 12 samples end up there.
- Email intake, public uploads, background workers, login, deployment, a second OCR provider.
- Fuzzy supplier matching, because a wrong match is worse than a held invoice.

**In hindsight:** I put a lot of effort into registration safety and recovery (claims, reconciliation, integration tests, packaging checks). With 8 hours I should have built a smaller version of that and used the time for the correction screen.

## 4. Design and technology choices

**Diagrams:** a component diagram and a per-invoice decision flow are in the planning notes.

**Flow:** file → hash (to skip if already seen) → Gemini reads the document → schema check → normalize in code → checks → save → if nothing blocks: database claim → one POST to the accounting API → confirmation. If something blocks, the invoice is saved as held with its reasons.

**What I chose and why**

- **Gemini 3.8 Flash** (free tier while developing): reads PDFs and scans directly in one request, so no separate OCR step. Production would use a paid plan because invoices contain supplier prices and bank details.
- **The LLM only transcribes.** Dates, yen, tax and all arithmetic are done in code, where they can be tested.
- **NestJS with TypeScript:** my strongest stack, with small modules for extraction, validation, accounting and workflow.
- **PostgreSQL** stores what the accounting API cannot: raw model output, validation results and registration claims, with a unique claim per supplier and invoice number.

**What I decided against:** OCR plus regex per supplier layout (breaks on every new layout), letting the LLM calculate totals or convert dates (dates that cannot be verified), and keeping my own copy of registered invoices as a second source of truth.

## 5. How you used AI, and how you checked it

**What you delegated to AI**

Codex wrote most of the code and tests. I spent a good amount of time in code reviewing and documentation. I planned the design first, then gave it one prompt per step (setup, extraction, normalization, checks, routing, one-command start), and each prompt ended with a check that I ran myself before moving on. The planning notes are included in the repository. Each prompt I provided carried hard rules: never edit `accounting_api.py`, never invent a value that is not printed, never "fix" an amount to make it balance. Gemini inside the application only transcribes; it has no tools and cannot approve anything.

**How you verified the output**

- Before running the system I wrote the outcome I expected for each invoice from my own reading of the samples: 8 registered, 1 duplicate (07), 3 held (08, 09, 10). The final live run matches it.
- I read the stored raw model output for each invoice instead of only the summary.
- The checks recompute every amount, so a misread digit usually shows up as a mismatch. The model's own confidence is not used.
- Limit: a consistent misreading (every number wrong in a way that still adds up) would pass. That is why section 7 asks for independent reconciliation.

**A case where the AI got it wrong**

- **Invoice 08:** the red handwriting says "3/15 に変更" ("changed to 3/15", written over the payment details). Gemini read it as "5 に変更" in both of my live runs and attached it to the payment field. The system holds the invoice because handwriting near payment details blocks, but a pipeline that trusted the text would have lost the due-date change.
- **Missing units:** in my first full run, the three text-based PDFs (01 to 03) came back with no units on any line, although 個 and 式 are printed. The required-unit check held them instead of letting the pipeline invent units. I fixed it with a stricter prompt and by feeding the PDF's table text to the model. I did not keep the failing output, so I cannot give a before/after accuracy number.

## 6. Integrating with the accounting system

I adapted to the API instead of the other way round: partner and tax codes come from the API's own lists, dates are ISO, amounts are integer yen, tax is rounded down per tax code exactly as the API does, and quantity and unit price are `null` for lump-sum lines. The API has no idempotency key and forgets everything on restart, so I write a database claim before every POST, allow one registration at a time, and never retry a POST whose outcome is unknown without checking the API first.

**Latest live run :** 8 registered, 1 duplicate, 3 held.

| Invoice | Result | How you handled it |
|---|---|---|
| 01 | Registered | All checks passed, posted once. |
| 02 | Registered | Two pages, 26 lines; every line's unit and the totals checked. |
| 03 | Registered | Mixed 8% and 10% tax; tax computed per rate, rounded down. |
| 04 | Registered | The "受領 1/20" stamp is kept as a note and does not change the issue date. |
| 05 | Registered | Lump-sum lines with no quantity or unit price allowed. |
| 06 | Registered | Different spelling of the supplier matched through its registration number. |
| 07 | Duplicate | Same supplier and invoice number as 01. Not posted; linked to 01. |
| 08 | Held | Handwriting on payment details (misread by the model). A person must confirm the due date. |
| 09 | Held | Printed total is ¥147,497 but lines plus tax equal ¥147,496. Not corrected; the supplier must confirm. |
| 10 | Held | Supplier registration T9090009000909 is not in the partner list. No fuzzy match; accounting must add the supplier. |
| 11 | Registered | Reiwa 8 date converted to 2026-02-05 in code. |
| 12 | Registered | The △30,000 discount line is treated as -30,000. |

Held invoices stay visible on the status page with their reasons. A corrected file is processed as new intake. There is no correction or retry flow inside the tool (see section 8).

## 7. Cost, limits, and risk in production

Measured from the final live run of the 12 samples: 22,024 input tokens, 29,092 output tokens (including the model's thinking), 205.6 seconds of total extraction time. Prices are Gemini 3.8 Flash per million tokens: $0.75 input / $3.75 output until 2026-12-31, then $1.50 / $7.50 from 2027-01-01 (Checked it on Google's pricing page on 2026-12-12; please check again before relying on them).

- **Cost per invoice** (and what makes it up): about 1,835 input and 2,424 output tokens on average. That is about **$0.0105** at the current introductory price and about **$0.021** at the 2027 price. Output tokens are 57% of the tokens but about 87% of the cost, because the model's thinking is billed as output.
- **Monthly cost at 1,000 invoices per month:** about **$10.50** now and about **$21** from 2027, plus small infrastructure costs. Two-page invoices cost roughly twice the average.
- **Processing time per invoice:** about **17 seconds** on average (9.8 to 36 seconds; the two-page invoice 02 is the slowest). 12 invoices take about 3.4 minutes one after another.
- **Where this breaks first:** (1) 1,000 invoices one at a time is about 4.8 hours, so month-end volume needs parallel workers and rate-limit handling; (2) held invoices cannot be corrected in the tool, so they pile up; (3) the accounting API forgets registrations on restart and has no idempotency key; (4) no login, no source-file archive, no monitoring.
- **How you would find out if something was registered incorrectly:** every registration keeps the file hash, the raw model output, the validation result and the exact payload sent. Compare them with independent evidence: a monthly reconciliation of registered invoices against paid amounts and a regular sample audit of originals. A misreading that still adds up would only be caught this way.

## 8. What you would do with another 8 hours

1. **A correction and approval screen with a retry path** for held invoices, because a quarter of the samples end there and have no way forward today.
2. **Parallel processing with a queue, plus a second reading of handwriting and amounts** (a second model or pass) for held cases, because speed at 1,000 invoices a month and the handwriting misread are the two biggest measured risks.
3. **Production basics:** login and roles, source-file archive, and agreeing idempotency and retention rules with the accounting-system owner.
