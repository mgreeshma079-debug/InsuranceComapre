from app.pricing import GST, HealthDetails, LifeDetails, price
from conftest import INTERNAL

HEALTH = {"category": "health", "age": 30, "members": 2, "sum_insured": 500_000, "city_tier": 1}


def test_quotes_sorted_cheapest_first_with_gst(client):
    r = client.post("/quotes", headers=INTERNAL, json=HEALTH)
    assert r.status_code == 201
    quotes = r.json()["quotes"]
    assert len(quotes) == 2
    assert quotes[0]["total_premium"] <= quotes[1]["total_premium"]
    q = quotes[0]
    assert abs(q["gst"] - round(q["base_premium"] * GST, 2)) < 0.01


def test_plan_filtered_when_sum_insured_exceeds_max(client):
    r = client.post("/quotes", headers=INTERNAL, json={**HEALTH, "sum_insured": 5_000_000})
    assert [q["plan_id"] for q in r.json()["quotes"]] == ["p-h2"]


def test_validation_rejects_bad_input(client):
    assert client.post("/quotes", headers=INTERNAL, json={**HEALTH, "age": 10}).status_code == 422
    assert client.post("/quotes", headers=INTERNAL, json={**HEALTH, "premium": 1}).status_code == 422
    assert client.post("/quotes", headers=INTERNAL, json={"category": "pets"}).status_code == 422


def test_requires_internal_token(client):
    assert client.post("/quotes", json=HEALTH).status_code == 401


def test_owned_quote_hidden_from_other_users(client):
    owner = {**INTERNAL, "x-user-id": "u1", "x-user-role": "customer"}
    other = {**INTERNAL, "x-user-id": "u2", "x-user-role": "customer"}
    service = {**INTERNAL, "x-user-id": "svc", "x-user-role": "service"}
    qid = client.post("/quotes", headers=owner, json=HEALTH).json()["quotes"][0]["quote_id"]
    assert client.get(f"/quotes/{qid}", headers=owner).status_code == 200
    assert client.get(f"/quotes/{qid}", headers=other).status_code == 404
    got = client.get(f"/quotes/{qid}", headers=service).json()
    assert got["expired"] is False and got["details"]["age"] == 30


def test_pricing_monotonic_in_age_and_smoking():
    plan = {"base_rate": 1000}
    young = price(plan, HealthDetails(**{**HEALTH, "age": 25}))["total_premium"]
    old = price(plan, HealthDetails(**{**HEALTH, "age": 55}))["total_premium"]
    assert old > young
    ns = price(plan, LifeDetails(category="life", age=30, cover_amount=10_000_000, term_years=20, smoker=False))
    sm = price(plan, LifeDetails(category="life", age=30, cover_amount=10_000_000, term_years=20, smoker=True))
    assert sm["total_premium"] > ns["total_premium"]


def test_motor_quote(client):
    r = client.post("/quotes", headers=INTERNAL, json={"category": "motor", "vehicle_type": "car", "vehicle_value": 800000,
                                                       "vehicle_age_years": 2, "ncb_percent": 20})
    assert r.status_code == 201 and r.json()["quotes"][0]["sum_insured"] == 688000
