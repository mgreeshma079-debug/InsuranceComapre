"""Documents each claim needs, by policy category and claim type.

The checklist is server-side configuration: the AI analyses documents but never decides which ones are required.
"""
from typing import Optional

DOCS: dict[str, dict[str, str]] = {
    "discharge_summary": {"label": "Hospital discharge summary",
                          "hint": "Issued by the hospital at discharge: diagnosis, admission and discharge dates, treatment given."},
    "hospital_bill": {"label": "Final hospital bill (itemised)",
                      "hint": "The final bill with the break-up of room, medicines, procedures and total amount."},
    "payment_receipts": {"label": "Payment receipts",
                         "hint": "Receipts for the amounts you paid to the hospital, pharmacy or provider."},
    "medical_reports": {"label": "Investigation / lab reports",
                        "hint": "Blood tests, scans, X-rays or other reports that support the diagnosis."},
    "prescription": {"label": "Doctor's prescription or consultation notes",
                     "hint": "The doctor's advice for admission or treatment."},
    "fir": {"label": "FIR / police report",
            "hint": "First Information Report filed with the police, with the FIR number and date."},
    "driving_licence": {"label": "Driving licence of the driver",
                        "hint": "Valid licence of the person driving at the time of the accident."},
    "registration_certificate": {"label": "Vehicle registration certificate (RC)",
                                 "hint": "RC of the insured vehicle, showing the registration number and owner."},
    "repair_estimate": {"label": "Garage repair estimate or invoice",
                        "hint": "Estimate or final invoice from the garage with parts and labour."},
    "non_traceable_certificate": {"label": "Police non-traceable (final) report",
                                  "hint": "Report from the police that the stolen vehicle could not be traced."},
    "death_certificate": {"label": "Death certificate",
                          "hint": "Issued by the municipal authority or registrar of births and deaths."},
    "medical_cause_certificate": {"label": "Medical certificate of cause of death",
                                  "hint": "Signed by the treating doctor or hospital, stating the cause of death."},
    "claimant_id_proof": {"label": "Nominee's identity proof",
                          "hint": "Identity proof of the nominee making the claim (numbers are masked before analysis)."},
    "postmortem_report": {"label": "Post-mortem report",
                          "hint": "Needed for accidental or unnatural death."},
    "travel_booking": {"label": "Original booking or tickets",
                       "hint": "Flight, hotel or tour booking confirmation for the cancelled trip."},
    "cancellation_proof": {"label": "Cancellation invoice or refund statement",
                           "hint": "From the airline, hotel or agent, showing the cancellation charges you lost."},
    "cancellation_reason_proof": {"label": "Proof of the reason for cancellation",
                                  "hint": "For example a medical certificate or hospital record of the illness."},
    "travel_proof": {"label": "Proof of travel",
                     "hint": "Boarding pass, e-ticket or itinerary showing you were travelling on the incident date."},
    "purchase_invoice": {"label": "Purchase invoices of the stolen items",
                         "hint": "Bills or invoices proving ownership and value of what was stolen."},
    "supporting_document": {"label": "Supporting document",
                            "hint": "Any document that shows what happened and what it cost."},
    "additional_bills": {"label": "Additional bills (itemised)",
                         "hint": "Bills for the extra expenses after your first claim: follow-up visits, post-treatment "
                                 "medicines, further repairs or other costs from the same incident."},
}

# (category, claim_type) -> [(doc_key, required)]
_HOSPITAL = [("discharge_summary", True), ("hospital_bill", True), ("payment_receipts", True), ("medical_reports", True),
             ("prescription", False)]
CHECKLISTS: dict[tuple[str, str], list[tuple[str, bool]]] = {
    ("health", "hospitalisation"): _HOSPITAL,
    ("health", "medical_emergency"): _HOSPITAL,
    ("health", "accident"): [("discharge_summary", True), ("hospital_bill", True), ("payment_receipts", True),
                             ("fir", False), ("medical_reports", False)],
    ("health", "other"): [("hospital_bill", True), ("medical_reports", True), ("supporting_document", False)],
    ("motor", "accident"): [("driving_licence", True), ("registration_certificate", True), ("repair_estimate", True),
                            ("fir", False)],
    ("motor", "theft"): [("fir", True), ("registration_certificate", True), ("non_traceable_certificate", True),
                         ("driving_licence", False)],
    ("motor", "other"): [("registration_certificate", True), ("repair_estimate", True), ("supporting_document", False)],
    ("life", "death"): [("death_certificate", True), ("medical_cause_certificate", True), ("claimant_id_proof", True),
                        ("postmortem_report", False)],
    ("travel", "trip_cancellation"): [("travel_booking", True), ("cancellation_proof", True),
                                      ("cancellation_reason_proof", True)],
    ("travel", "medical_emergency"): [("hospital_bill", True), ("medical_reports", True), ("travel_proof", True),
                                      ("payment_receipts", False)],
    ("travel", "accident"): [("hospital_bill", True), ("medical_reports", True), ("travel_proof", True), ("fir", False)],
    ("travel", "theft"): [("fir", True), ("purchase_invoice", True), ("travel_proof", True)],
    ("travel", "other"): [("travel_proof", True), ("supporting_document", True)],
}

# Supplementary claim (more expenses from an incident already claimed), by policy category. Life claims have none.
SUPPLEMENTARY: dict[str, list[tuple[str, bool]]] = {
    "health": [("additional_bills", True), ("payment_receipts", True), ("prescription", False), ("medical_reports", False)],
    "motor": [("additional_bills", True), ("payment_receipts", True), ("supporting_document", False)],
    "travel": [("additional_bills", True), ("payment_receipts", True), ("supporting_document", False)],
}

# Documents whose amounts are compared with the claimed amount.
BILL_DOCS = {"hospital_bill", "repair_estimate", "cancellation_proof", "purchase_invoice", "additional_bills"}


def claim_types_for(category: str) -> list[str]:
    return [ct for (cat, ct) in CHECKLISTS if cat == category]


def checklist_for(category: str, claim_type: str, *, supplementary: bool = False) -> Optional[list[dict]]:
    items = SUPPLEMENTARY.get(category) if supplementary else CHECKLISTS.get((category, claim_type))
    if items is None:
        return None
    return [{"key": key, "required": required, **DOCS[key]} for key, required in items]
