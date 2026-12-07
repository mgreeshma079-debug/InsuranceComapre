Fictional KYC test documents (text PDFs) for user-service document KYC.
None of these people or numbers are real.

A PAN can belong to only one account, so make fresh samples first (from the repo root):
   npm run samples
It prints a new PAN for Asha Rao and writes it to CURRENT-PAN.txt in this folder.

How to try it:
1. Log in as a new customer and open My account -> Profile.
2. Set the name "Asha Rao" and date of birth 1992-08-15, then save.
3. Enter the PAN from CURRENT-PAN.txt. KYC status becomes "ID proof needed".
4. Upload one of the PDFs:
   - pan-card-asha-rao.pdf     (document type: PAN card) -> expected Verified
   - aadhaar-asha-rao.pdf      (document type: Aadhaar)  -> Verified if the AI matches name and date of birth,
                                                            otherwise Under review (an agent decides)
   - pan-card-wrong-person.pdf (document type: PAN card) -> expected Under review (PAN, name and DOB do not match)
   Uploading the Aadhaar PDF with document type "PAN card" asks you for a different document.
5. Anything "Under review" appears on the Staff page (agent or admin) under KYC reviews.

The AI check needs the AZURE_AI_* settings (see .env.example). Without them every upload goes to review.
