"""Premium rating engine. Pure functions - easy to unit test, easy to swap for an ML model later.

All monetary values are INR. GST on insurance premiums in India is 18%.
`plan["base_rate"]` meaning per category:
  health: annual premium per 1 lakh sum insured for a 25-year-old
  life:   annual premium per 10 lakh cover for a 25-year-old non-smoker
  motor:  own-damage rate as % of IDV
  travel: premium per traveller per day
"""
from typing import Annotated, Literal, Union

from pydantic import BaseModel, ConfigDict, Field

GST = 0.18
LAKH = 100_000


class _Base(BaseModel):
    model_config = ConfigDict(extra="forbid")


class HealthDetails(_Base):
    category: Literal["health"]
    age: int = Field(ge=18, le=80)
    members: int = Field(ge=1, le=6)
    sum_insured: int = Field(ge=2 * LAKH, le=100 * LAKH)
    city_tier: Literal[1, 2, 3] = 1
    smoker: bool = False
    pre_existing_disease: bool = False


class LifeDetails(_Base):
    category: Literal["life"]
    age: int = Field(ge=18, le=65)
    cover_amount: int = Field(ge=10 * LAKH, le=500 * LAKH)
    term_years: int = Field(ge=5, le=40)
    smoker: bool = False


class MotorDetails(_Base):
    category: Literal["motor"]
    vehicle_type: Literal["car", "bike"]
    vehicle_value: int = Field(ge=20_000, le=20_000_000, description="Insured Declared Value (IDV)")
    vehicle_age_years: int = Field(ge=0, le=15)
    ncb_percent: Literal[0, 20, 25, 35, 45, 50] = 0


class TravelDetails(_Base):
    category: Literal["travel"]
    region: Literal["asia", "europe", "usa", "worldwide"]
    days: int = Field(ge=1, le=180)
    travellers: int = Field(ge=1, le=10)
    max_age: int = Field(ge=1, le=85)


QuoteDetails = Annotated[Union[HealthDetails, LifeDetails, MotorDetails, TravelDetails], Field(discriminator="category")]


def _health(plan: dict, d: HealthDetails) -> tuple[float, int]:
    age_factor = 1 + max(0, d.age - 25) * 0.035
    members_factor = 1 + (d.members - 1) * 0.55  # family floater discount vs individual policies
    city = {1: 1.15, 2: 1.0, 3: 0.9}[d.city_tier]
    base = plan["base_rate"] * (d.sum_insured / LAKH) * age_factor * members_factor * city
    base *= 1.25 if d.smoker else 1.0
    base *= 1.30 if d.pre_existing_disease else 1.0
    return base, d.sum_insured


def _life(plan: dict, d: LifeDetails) -> tuple[float, int]:
    age_factor = 1.06 ** max(0, d.age - 25)
    term_factor = 1 + (d.term_years - 10) * 0.012
    base = plan["base_rate"] * (d.cover_amount / (10 * LAKH)) * age_factor * term_factor
    base *= 1.7 if d.smoker else 1.0
    return base, d.cover_amount


def _motor(plan: dict, d: MotorDetails) -> tuple[float, int]:
    depreciation = min(0.5, d.vehicle_age_years * 0.07)
    idv = d.vehicle_value * (1 - depreciation)
    own_damage = idv * plan["base_rate"] / 100 * (1 - d.ncb_percent / 100)
    third_party = 2094 if d.vehicle_type == "car" else 714  # indicative IRDAI TP tariff
    return own_damage + third_party, int(idv)


def _travel(plan: dict, d: TravelDetails) -> tuple[float, int]:
    region = {"asia": 1.0, "europe": 1.6, "usa": 2.2, "worldwide": 2.5}[d.region]
    age = 1.0 if d.max_age < 60 else 1.8
    base = plan["base_rate"] * d.days * d.travellers * region * age
    sum_insured = {"asia": 50_000, "europe": 100_000, "usa": 250_000, "worldwide": 250_000}[d.region] * 83  # USD→INR
    return base, sum_insured


_RATERS = {"health": _health, "life": _life, "motor": _motor, "travel": _travel}


def price(plan: dict, details) -> dict | None:
    """Returns a premium breakdown, or None if the plan cannot cover this risk."""
    base, sum_insured = _RATERS[details.category](plan, details)
    if plan.get("max_sum_insured") and sum_insured > plan["max_sum_insured"]:
        return None
    if plan.get("max_entry_age") and getattr(details, "age", 0) > plan["max_entry_age"]:
        return None
    base = round(base, 2)
    gst = round(base * GST, 2)
    return {"base_premium": base, "gst": gst, "total_premium": round(base + gst, 2), "sum_insured": sum_insured}
