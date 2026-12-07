// Generates fictional text PDFs for trying document KYC in user-service.
// Each PAN can belong to only one account (the "one identity, one account" guardrail), so every run creates a NEW
// random PAN for Asha Rao. It is printed and written to CURRENT-PAN.txt: enter that PAN in the profile.
// Usage (from the repo root): npm run samples   (or: node samples/kyc-test-pdfs/make.mjs)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makePdf } from '@insure/common/testing';

const dir = path.dirname(fileURLToPath(import.meta.url));
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const pick = () => LETTERS[crypto.randomInt(LETTERS.length)];

/** Fictional PAN in the real format: 3 letters, P (individual), first letter of surname, 4 digits, check letter. */
export function randomPan(surnameInitial = 'R') {
  return `${pick()}${pick()}${pick()}P${surnameInitial}${String(crypto.randomInt(10000)).padStart(4, '0')}${pick()}`;
}

export const panCardText = (pan, name, father, dob) =>
  ['INCOME TAX DEPARTMENT', 'GOVT. OF INDIA', 'Permanent Account Number Card', pan, `Name: ${name}`, `Father's Name: ${father}`,
    `Date of Birth: ${dob}`].join('\n');

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pan = randomPan('R');
  const ref = crypto.randomBytes(2).toString('hex');
  const files = {
    'pan-card-asha-rao.pdf': panCardText(pan, 'ASHA RAO', 'RAMESH RAO', '15/08/1992'),
    // Aadhaar: name + DOB only (the number is fictional and is masked before the AI sees it). Always goes to a
    // staff review unless the date of birth and name both match.
    'aadhaar-asha-rao.pdf': ['Government of India', 'Asha Rao', 'DOB: 15/08/1992', 'Female', `1234 5678 ${String(crypto.randomInt(10000)).padStart(4, '0')}`, `Ref ${ref}`].join('\n'),
    'pan-card-wrong-person.pdf': panCardText(randomPan('K'), 'VIKRAM KAPOOR', 'SURESH KAPOOR', '02/03/1985'),
  };
  for (const [name, text] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), makePdf(text));
  }
  fs.writeFileSync(path.join(dir, 'CURRENT-PAN.txt'), `${pan}\n`);
  console.log(`KYC samples written. Profile: name "Asha Rao", date of birth 1992-08-15, PAN ${pan} (also in samples/kyc-test-pdfs/CURRENT-PAN.txt).`);
}
