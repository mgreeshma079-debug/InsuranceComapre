"""Explainable rule-based fraud score (0..1). Swap for an ML model behind the same signature later."""
from datetime import date


def fraud_score(*, claim_amount: float, sum_insured: int, policy_start: date, incident_date: date,
                prior_claims: int, description: str) -> tuple[float, list[str]]:
    score, reasons = 0.0, []
    ratio = claim_amount / max(sum_insured, 1)
    if ratio > 0.8:
        score += 0.35
        reasons.append("claim_near_sum_insured")
    elif ratio > 0.5:
        score += 0.15
        reasons.append("high_claim_ratio")
    days_in_force = (incident_date - policy_start).days
    if days_in_force < 30:
        score += 0.3
        reasons.append("incident_soon_after_inception")
    if prior_claims >= 2:
        score += 0.2
        reasons.append("frequent_claimant")
    if len(description.split()) < 8:
        score += 0.1
        reasons.append("thin_description")
    if claim_amount % 10000 == 0:
        score += 0.05
        reasons.append("round_amount")
    return round(min(score, 1.0), 2), reasons
