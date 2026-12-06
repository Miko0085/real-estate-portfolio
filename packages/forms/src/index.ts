import type { CampaignAttribution } from '@estate/analytics';

export type FieldError = { field: string; message: string };
export type SubmissionResult = { ok: true; demo: boolean; message: string } | { ok: false; demo: boolean; message: string };
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phonePattern = /^\([2-9][0-9]{2}\) [0-9]{3}-[0-9]{4}$/;
export const allowedBudgets = ['under-1.5m','1.5-2.5m','2.5-4m','4m-plus','undecided'];
export const allowedTypes = ['1-bedroom','2-bedroom','3-bedroom','undecided'];
export const allowedPurposes = ['own-use','investment','both'];
export const allowedTimelines = ['now','1-3-months','3-6-months','exploring'];
export const allowedFinancing = ['cash','mortgage','undecided'];
export const usPhonePattern = '^\\([2-9][0-9]{2}\\) [0-9]{3}-[0-9]{4}$';

/** Format and constrain optional contact numbers to the North American 10-digit format. */
export function formatUsPhone(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('+') && !trimmed.startsWith('+1')) return trimmed.slice(0, 24);
  let digits = Array.from(raw).filter(ch => ch >= '0' && ch <= '9').join('');
  if (digits.startsWith('1')) digits = digits.slice(1);
  digits = digits.slice(0, 10);
  if (!digits) return '';
  if (digits.length < 4) return `(${digits}`;
  if (digits.length < 7) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

export function isUsPhone(value: string): boolean {
  return new RegExp(usPhonePattern).test(value);
}

const sellerValueMax: Record<string, number> = { 'under-250k': 249999, '250-500k': 500000, '500k-1m': 1000000, '1-2.5m': 2500000, 'over-2.5m': 2500001 };

function nonBlank(value: unknown): string | undefined {
  const text = String(value ?? '').trim();
  return text || undefined;
}

function hubspotBudgetMax(payload: Record<string, unknown>): string | undefined {
  const direct = Number(payload.budget_max ?? payload.price_expectation);
  if (Number.isFinite(direct) && direct > 0) return String(Math.round(direct));
  const seller = sellerValueMax[String(payload.estimated_value ?? '')];
  if (seller) return String(seller);
  const buyer = ({ 'under-300k': 299999, '300-600k': 600000, '600k-1m': 1000000, 'over-1m': 2000000 } as Record<string, number>)[String(payload.budget ?? '')];
  return buyer ? String(buyer) : undefined;
}

/** Map one website submission to the existing Contact properties on the shared HubSpot form. */
export function toHubSpotFormFields(payload: Record<string, unknown>): Array<{ name: string; value: string }> {
  const transaction = String(payload.transaction_type ?? payload.intent ?? '').toUpperCase() === 'SELL' || String(payload.lead_type ?? '').toUpperCase() === 'SELLER' ? 'SELL' : 'BUY';
  const sellerSummary = [payload.selling_reason, payload.occupancy, payload.condition, payload.bedrooms, payload.size_sqft, payload.notes]
    .map(nonBlank).filter(Boolean).join(' · ');
  const summary = nonBlank(payload.summary) ?? sellerSummary ?? nonBlank(payload.message);
  const values: Array<[string, unknown]> = [
    ['firstname', payload.name], ['email', payload.email], ['phone', payload.phone],
    ['hs_lead_status', payload.lead_status], ['legion_lc_web_submission_id', payload.submission_id],
    ['legion_lc_web_form_type', payload.form_type], ['legion_lc_web_budget', payload.budget],
    ['legion_lc_web_objective', payload.objective], ['legion_lc_web_timeline', payload.timeline],
    ['legion_lc_intent', transaction], ['legion_lc_lead_type', payload.lead_type ?? (transaction === 'SELL' ? 'SELLER' : 'BUYER')],
    ['legion_lc_property', payload.property_address ?? payload.area_building ?? payload.market],
    ['legion_lc_budget_max', hubspotBudgetMax(payload)], ['legion_lc_timeline', payload.timeline],
    ['legion_lc_representation', payload.representation], ['legion_lc_summary', summary],
  ];
  return values.flatMap(([name, value]) => { const text = nonBlank(value); return text ? [{ name, value: text }] : []; });
}
export function validateOffplan(data: Record<string, unknown>): FieldError[] {
  const errors: FieldError[] = [];
  const requiredSelect = (field: string, choices: string[], title: string) => {
    if (!choices.includes(String(data[field] ?? ''))) errors.push({ field, message: `Select ${title.toLowerCase()}.` });
  };
  requiredSelect('budget', allowedBudgets, 'a budget');
  requiredSelect('property_type', allowedTypes, 'a residence type');
  requiredSelect('purpose', allowedPurposes, 'a purchase purpose');
  requiredSelect('timeline', allowedTimelines, 'a timeline');
  requiredSelect('financing', allowedFinancing, 'a financing method');
  if (String(data.name ?? '').trim().length < 2) errors.push({ field:'name', message:'Enter your name (at least 2 characters).' });
  const email = String(data.email ?? '').trim();
  const phone = String(data.phone ?? '').trim();
  if (!email && !phone) {
    errors.push({field:'email', message:'Add your email or phone number.'});
    errors.push({field:'phone', message:'Add your phone number or email.'});
  } else {
    if (email && !emailPattern.test(email)) errors.push({field:'email', message:'Enter a valid email address.'});
    if (phone && !phonePattern.test(phone)) errors.push({field:'phone', message:'Enter a valid phone number with country code.'});
  }
  if (data.consent !== true && data.consent !== 'on') errors.push({field:'consent', message:'Consent is required to send this enquiry.'});
  return errors;
}
export async function submitLead(payload: Record<string, unknown> & { attribution: CampaignAttribution }, endpoint: string, signal?: AbortSignal): Promise<SubmissionResult> {
  if (!endpoint.trim()) return {ok:false, demo:true, message:'Demo form: your details were validated locally, but no lead was sent or stored. Connect a secure endpoint to enable submissions.'};
  let url: URL;
  try { url = new URL(endpoint, typeof window === 'undefined' ? 'https://example.com' : window.location.origin); }
  catch { return {ok:false,demo:false,message:'Submission endpoint is not configured correctly.'}; }
  if (!['https:','http:'].includes(url.protocol) || (url.protocol === 'http:' && url.hostname !== 'localhost')) return {ok:false,demo:false,message:'Only HTTPS submission endpoints are supported.'};
  try {
    const isHubSpotForms = url.hostname === 'api.hsforms.com' && url.pathname.includes('/submissions/');
    const isLegionAgency = url.pathname.includes('/v1/providers/agency-website/leads');
    const body = isHubSpotForms
      ? JSON.stringify({ fields: toHubSpotFormFields(payload), context: { pageUri: typeof window === 'undefined' ? undefined : window.location.href } })
      : isLegionAgency ? JSON.stringify(toLegionAgencyEvent(payload))
      : JSON.stringify(payload);
    const response = await fetch(url.toString(), {method:'POST',headers:{'Content-Type':'application/json'},body,signal,credentials:'omit',redirect:'error'});
    if (!response.ok) return {ok:false,demo:false,message:'The enquiry could not be sent. Please try again.'};
    const receipt: unknown = await response.json().catch(() => null);
    if (isHubSpotForms) return {ok:true,demo:false,message:'Your enquiry was received successfully.'};
    if (isLegionAgency && receipt && typeof receipt === 'object' && (receipt as { status?: unknown }).status === 'accepted' && typeof (receipt as { reference?: unknown }).reference === 'string') return {ok:true,demo:false,message:'Your enquiry was received successfully.'};
    if (!receipt || typeof receipt !== 'object' || !('ok' in receipt) || (receipt as {ok:unknown}).ok !== true || !('lead_id' in receipt) || typeof (receipt as {lead_id:unknown}).lead_id !== 'string' || !(receipt as {lead_id:string}).lead_id) return {ok:false,demo:false,message:'The receiving service did not confirm delivery. Please contact the operator directly.'};
    return {ok:true,demo:false,message:'Your enquiry was received successfully.'};
  } catch { return {ok:false,demo:false,message:'Connection problem. Please try again later.'}; }
}

/** Canonical website → Core envelope. No credentials are included in this browser payload. */
export function toLegionAgencyEvent(payload: Record<string, unknown>): Record<string, unknown> {
  const transaction = payload.transaction_type === 'SELL' ? 'SELL' : 'BUY';
  const fullName = String(payload.name ?? '').trim().split(/\s+/).filter(Boolean);
  const numeric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  const budget = String(payload.budget ?? '');
  const budgetMax = numeric(payload.budget_max) ?? ({ 'under-300k': 299999, '300-600k': 600000, '600k-1m': 1000000, 'over-1m': 2000000 } as Record<string, number | undefined>)[budget];
  const budgetMin = numeric(payload.budget_min) ?? ({ '300-600k': 300000, '600k-1m': 600001, 'over-1m': 1000001 } as Record<string, number | undefined>)[budget];
  const priceExpectation = numeric(payload.price_expectation) ?? ({ 'under-250k': 249999, '250-500k': 500000, '500k-1m': 1000000, '1-2.5m': 2500000, 'over-2.5m': 2500001 } as Record<string, number | undefined>)[String(payload.estimated_value ?? '')];
  const nonEmpty = (value: unknown) => value == null || value === '' ? undefined : String(value);
  return {
    event_id: String(payload.submission_id), type: transaction === 'SELL' ? 'SELLER_INQUIRY' : 'BUYER_INQUIRY', occurredAt: String(payload.submitted_at ?? new Date().toISOString()),
    person: { firstName: fullName[0] ?? null, lastName: fullName.slice(1).join(' ') || null, emails: nonEmpty(payload.email) ? [String(payload.email)] : [], phones: nonEmpty(payload.phone) ? [String(payload.phone)] : [] },
    property: transaction === 'SELL' ? { street: nonEmpty(payload.property_address ?? payload.area_building), propertyType: nonEmpty(payload.property_type), condition: nonEmpty(payload.condition), estimatedMarketValue: priceExpectation } : null,
    inquiry: { message: nonEmpty(payload.message ?? payload.notes), valuationRequested: transaction === 'SELL' },
    qualification: transaction === 'SELL' ? { intent: 'SELL', propertyType: nonEmpty(payload.property_type), sellerTimeline: nonEmpty(payload.timeline), sellerMotivation: nonEmpty(payload.selling_reason ?? payload.notes), priceExpectation, representationStatus: nonEmpty(payload.representation), authority: nonEmpty(payload.authority), mortgageEquity: nonEmpty(payload.mortgage_equity), area: nonEmpty(payload.area_building) } : { intent: 'BUY', area: nonEmpty(payload.market), budgetMin, budgetMax, timeline: nonEmpty(payload.timeline), financingStatus: nonEmpty(payload.financing), representationStatus: nonEmpty(payload.representation), propertyType: nonEmpty(payload.property_type) },
    attribution: { landingPage: nonEmpty(payload.landing_page), formId: nonEmpty(payload.form_id), utmSource: nonEmpty(payload.utm_source), utmMedium: nonEmpty(payload.utm_medium), utmCampaign: nonEmpty(payload.utm_campaign) },
    consent: { email: Boolean(payload.email), timestamp: String(payload.submitted_at ?? new Date().toISOString()), source: 'INVESTOR_ADVISORY_WEBSITE' },
  };
}
