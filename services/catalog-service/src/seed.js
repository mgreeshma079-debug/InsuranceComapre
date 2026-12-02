// Demo catalog. Insurer names are fictional.
export const CATEGORIES = [
  { id: 'health', name: 'Health Insurance', tagline: 'Cashless hospitalisation across 10,000+ hospitals' },
  { id: 'life', name: 'Term Life Insurance', tagline: 'High cover at low premiums for your family' },
  { id: 'motor', name: 'Car & Bike Insurance', tagline: 'Comprehensive + third-party, instant renewal' },
  { id: 'travel', name: 'Travel Insurance', tagline: 'Medical + trip cover for international travel' },
];

const L = 100000;

export const PLANS = [
  // health: base_rate = annual premium per 1 lakh SI at age 25
  { id: 'hlt-aegis-secure', category: 'health', insurer: 'Aegis General', name: 'Secure Health', base_rate: 820, max_sum_insured: 25 * L, max_entry_age: 65, claim_settlement_ratio: 96.2, rating: 4.3, features: ['Cashless at 9,800 hospitals', 'No room rent cap', 'Annual health check-up'] },
  { id: 'hlt-banyan-family', category: 'health', insurer: 'Banyan Health', name: 'Family First', base_rate: 760, max_sum_insured: 50 * L, max_entry_age: 70, claim_settlement_ratio: 94.8, rating: 4.1, features: ['Restore benefit 100%', 'Maternity cover after 2 yrs', 'AYUSH cover'] },
  { id: 'hlt-cedar-max', category: 'health', insurer: 'Cedar Assurance', name: 'Max Shield', base_rate: 990, max_sum_insured: 100 * L, max_entry_age: 80, claim_settlement_ratio: 98.1, rating: 4.6, features: ['Unlimited restore', 'Global cover', 'OPD cover'] },
  { id: 'hlt-delta-basic', category: 'health', insurer: 'Delta Insure', name: 'Arogya Basic', base_rate: 640, max_sum_insured: 10 * L, max_entry_age: 60, claim_settlement_ratio: 91.5, rating: 3.8, features: ['Low premium', 'Co-pay 10%', 'Day-care procedures'] },
  // life: base_rate = annual premium per 10 lakh cover at age 25, non-smoker
  { id: 'life-aegis-term', category: 'life', insurer: 'Aegis Life', name: 'iTerm Plus', base_rate: 520, max_sum_insured: 500 * L, max_entry_age: 65, claim_settlement_ratio: 99.1, rating: 4.7, features: ['Cover till 85', 'Critical illness rider', 'Waiver of premium'] },
  { id: 'life-banyan-smart', category: 'life', insurer: 'Banyan Life', name: 'Smart Protect', base_rate: 480, max_sum_insured: 200 * L, max_entry_age: 60, claim_settlement_ratio: 98.4, rating: 4.4, features: ['Return of premium option', 'Accidental death benefit'] },
  { id: 'life-cedar-family', category: 'life', insurer: 'Cedar Life', name: 'Family Income', base_rate: 560, max_sum_insured: 500 * L, max_entry_age: 65, claim_settlement_ratio: 99.4, rating: 4.8, features: ['Monthly income payout', 'Terminal illness benefit'] },
  // motor: base_rate = own-damage rate as % of IDV
  { id: 'mtr-aegis-comp', category: 'motor', insurer: 'Aegis General', name: 'Drive Comprehensive', base_rate: 2.6, claim_settlement_ratio: 95.0, rating: 4.2, features: ['Zero depreciation', '24x7 roadside assistance', 'Cashless at 4,500 garages'] },
  { id: 'mtr-delta-value', category: 'motor', insurer: 'Delta Insure', name: 'Value Motor', base_rate: 2.1, claim_settlement_ratio: 90.3, rating: 3.9, features: ['Low premium', 'Engine protect add-on'] },
  { id: 'mtr-cedar-elite', category: 'motor', insurer: 'Cedar Assurance', name: 'Elite Motor', base_rate: 3.0, claim_settlement_ratio: 97.6, rating: 4.5, features: ['Return to invoice', 'Key replacement', 'Consumables cover'] },
  // travel: base_rate = premium per traveller per day (asia baseline)
  { id: 'trv-banyan-globe', category: 'travel', insurer: 'Banyan General', name: 'Globe Trotter', base_rate: 55, claim_settlement_ratio: 93.0, rating: 4.0, features: ['Medical up to $250k', 'Baggage loss', 'Flight delay'] },
  { id: 'trv-aegis-voyage', category: 'travel', insurer: 'Aegis General', name: 'Voyage Secure', base_rate: 62, claim_settlement_ratio: 95.5, rating: 4.4, features: ['Adventure sports', 'Passport loss', 'Trip cancellation'] },
];
