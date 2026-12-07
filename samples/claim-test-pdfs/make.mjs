// Generates fictional text PDFs for testing the AI claim assistant.
// Every run stamps a new reference number, so the files are different each time: the duplicate-file guardrail
// rejects a file that was already submitted with another claim, so use fresh files for every test claim.
// Usage (repo root): npm run samples
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePdf } from '../../libs/node-common/testing.js';

const OUT = path.dirname(fileURLToPath(import.meta.url));
const ref = crypto.randomBytes(3).toString('hex').toUpperCase();
const HOSP = ['SUNRISE MULTISPECIALITY HOSPITAL', '12 MG Road, Bengaluru 560001 | Reg. No. KA/BLR/HOSP/2211', ''];
const today = new Date();
const d = `${String(today.getDate()).padStart(2, '0')}-${String(today.getMonth() + 1).padStart(2, '0')}-${today.getFullYear()}`;
const PATIENT = ['Patient: Asha Rao   Age/Sex: 34 / F   UHID: SMH-558120', `Admission: ${d} 07:40   Discharge: ${d} 19:15`,
  'Treating doctor: Dr. Vikram Shetty (MD, Internal Medicine)', ''];
const ACC = ['Patient: Asha Rao   Age/Sex: 34 / F   UHID: SMH-558120', `Admission: ${d} 09:10   Discharge: ${d} 18:30`,
  'Treating doctor: Dr. Meera Kulkarni (MS, Orthopaedics)', ''];

const DOCS = {
  '1-discharge-summary.pdf': [...HOSP, `DISCHARGE SUMMARY   Ref: DS-${ref}`, '', ...PATIENT,
    'Diagnosis: Acute gastroenteritis with moderate dehydration.',
    'Treatment given: IV fluids (RL 3 litres), IV ondansetron, IV pantoprazole, oral rehydration.',
    'Investigations: CBC, serum electrolytes, stool routine (reports attached).',
    'Condition at discharge: stable, tolerating oral diet.', '', `Signed: Dr. Vikram Shetty   Date: ${d}`],
  '2-final-hospital-bill.pdf': [...HOSP, `FINAL BILL (ITEMISED)   Bill No: SMH/IP/${ref}   Date: ${d}`, '', ...PATIENT,
    'Room charges (day care bed, 1 day) ...... Rs 3,500', 'Doctor consultation ...... Rs 1,500', 'IV fluids and medicines ...... Rs 6,250',
    'Laboratory investigations ...... Rs 2,800', 'Nursing charges ...... Rs 1,200', 'Consumables ...... Rs 1,500', 'Pharmacy at discharge ...... Rs 2,000',
    '', 'TOTAL BILL AMOUNT: Rs 18,750', 'Amount paid by patient: Rs 18,750   Balance: Rs 0'],
  '3-payment-receipt.pdf': [...HOSP, `PAYMENT RECEIPT   Receipt No: SMH/RCPT/${ref}`, '', 'Received from: Asha Rao (UHID: SMH-558120)',
    `Date: ${d}`, `Against bill: SMH/IP/${ref}`, 'Amount received: Rs 18,750 (Rupees Eighteen Thousand Seven Hundred Fifty only)', 'Mode: UPI', '', 'Cashier: R. Kumar'],
  '4-lab-reports.pdf': [...HOSP, `LABORATORY REPORT   Lab No: LAB-${ref}   Sample collected: ${d} 08:05`, '', PATIENT[0], 'Referred by: Dr. Vikram Shetty', '',
    'Haemoglobin ...... 13.1 g/dL (12.0 - 15.5)', 'Total WBC count ...... 11,800 /uL (4,000 - 11,000) HIGH', 'Serum sodium ...... 131 mmol/L (135 - 145) LOW',
    'Stool routine ...... pus cells 8-10/hpf', '', 'Impression: findings consistent with acute gastroenteritis with dehydration.'],
  'X-wrong-restaurant-bill.pdf': ['SPICE GARDEN RESTAURANT', 'Koramangala, Bengaluru', '', `Table 7   Date: ${d}   Invoice: SG/${ref}`, '',
    'Paneer tikka x2 ...... Rs 640', 'Butter naan x4 ...... Rs 240', 'Dal makhani ...... Rs 320', '', 'Total incl. GST: Rs 1,200', 'Thank you, visit again!'],
  'accident/1-discharge-summary.pdf': [...HOSP, `DISCHARGE SUMMARY (DAY CARE)   Ref: DS-${ref}`, '', ...ACC,
    'Diagnosis: Undisplaced fracture of the right distal radius (wrist) after a road traffic accident.',
    `History: two-wheeler skid on Hosur Road at about 08:30 on ${d}; brought to emergency by family.`,
    'Investigations: X-ray right wrist - undisplaced distal radius fracture.',
    'Treatment given: closed reduction under local anaesthesia, below-elbow plaster cast, IV analgesics, tetanus toxoid.',
    'Condition at discharge: stable.', '', `Signed: Dr. Meera Kulkarni   Date: ${d}`],
  'accident/2-final-hospital-bill.pdf': [...HOSP, `FINAL BILL (ITEMISED)   Bill No: SMH/DC/${ref}   Date: ${d}`, '', ...ACC,
    'Emergency and day care bed ...... Rs 4,000', 'Orthopaedic consultation ...... Rs 1,500', 'X-ray right wrist (2 views) ...... Rs 1,200',
    'Closed reduction procedure ...... Rs 9,500', 'Plaster cast and consumables ...... Rs 3,800', 'Medicines and injections ...... Rs 2,200', 'Dressing ...... Rs 600',
    '', 'TOTAL BILL AMOUNT: Rs 22,800', 'Amount paid by patient: Rs 22,800   Balance: Rs 0'],
  'accident/3-payment-receipt.pdf': [...HOSP, `PAYMENT RECEIPT   Receipt No: SMH/RCPT/${ref}`, '', 'Received from: Asha Rao (UHID: SMH-558120)',
    `Date: ${d}`, `Against bill: SMH/DC/${ref}`, 'Amount received: Rs 22,800 (Rupees Twenty Two Thousand Eight Hundred only)', 'Mode: Debit card', '', 'Cashier: R. Kumar'],
  'supplementary/1-follow-up-bill.pdf': [...HOSP, `OPD BILL   Bill No: SMH/OP/${ref}   Date: ${d}`, 'Patient: Asha Rao   UHID: SMH-558120', '',
    'Orthopaedic follow-up consultation (Dr. Meera Kulkarni) ...... Rs 1,000', 'X-ray right wrist (review) ...... Rs 1,200', 'Crepe bandage ...... Rs 400',
    '', 'TOTAL: Rs 2,600   Paid: Rs 2,600'],
  'supplementary/2-follow-up-receipt.pdf': [...HOSP, `PAYMENT RECEIPT   Receipt No: SMH/RCPT/F-${ref}`, '', 'Received from: Asha Rao (UHID: SMH-558120)',
    `Date: ${d}`, `Against bill: SMH/OP/${ref}`, 'Amount received: Rs 2,600   Mode: UPI'],
  'appeal/consumables-breakup.pdf': [...HOSP, `CONSUMABLES BREAK-UP for Bill No: SMH/DC/${ref}   Date: ${d}`, 'Patient: Asha Rao', '',
    'Plaster of Paris cast material ...... Rs 2,600', 'Cotton padding and crepe ...... Rs 700', 'Sling ...... Rs 500', 'Total plaster and consumables: Rs 3,800',
    'Note: plaster cast material is part of the fracture treatment (closed reduction).'],
};

for (const [name, lines] of Object.entries(DOCS)) {
  const file = path.join(OUT, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, makePdf(lines.join('\n')));
}
console.log(`Generated ${Object.keys(DOCS).length} sample PDFs in samples/claim-test-pdfs (reference ${ref}, dated ${d}).`);
