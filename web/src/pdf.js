import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { zipSync, strToU8 } from 'fflate';
import { diagnosisCode, get, isYes, patientName } from './data.js';

const root = `${import.meta.env?.BASE_URL || '/'}forms/`;
let resourcesPromise;

async function fetchAsset(name, kind = 'json') {
  const response = await fetch(`${root}${name}`);
  if (!response.ok) throw new Error(`Could not load form asset: ${name}`);
  return kind === 'pdf' ? new Uint8Array(await response.arrayBuffer()) : response.json();
}

export function loadResources() {
  resourcesPromise ??= Promise.all([
    fetchAsset('schema.json'),
    fetchAsset('demographic_2024.json'), fetchAsset('demographic_widgets.json'),
    fetchAsset('oar_psychotherapy_2025.json'), fetchAsset('timeliness_2026.json'),
    fetchAsset('diagnosis_short_descriptions.json'),
    fetchAsset('field_fit_spec.json'), fetchAsset('demographic_background.pdf', 'pdf'),
    fetchAsset('oar_background.pdf', 'pdf'), fetchAsset('timeliness_template.pdf', 'pdf'),
  ]).then(([schema, demographicMap, widgets, oarMap, timelinessMap, diagnosisDescriptions, fitSpec, demographicPdf, oarPdf, timelinessPdf]) =>
    ({ schema, demographicMap, widgets, oarMap, timelinessMap, diagnosisDescriptions, fitSpec, demographicPdf, oarPdf, timelinessPdf }));
  return resourcesPromise;
}

export class FieldFitError extends Error {
  constructor(key, form) {
    super(`${key} is too long for the ${form} form. Shorten the wording and generate again.`);
    this.key = key;
  }
}

const clean = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const lower = (value) => clean(value).toLowerCase();
const normalize = (value) => lower(value).replace(/[^a-z0-9]/g, '');
const truthy = isYes;
const has = (data, key) => Boolean(clean(get(data, key)));
const inGroup = (data, key, value) => (get(data, key, []) || []).some((item) => normalize(item) === normalize(value));

function conditionalValue(data, key, schema) {
  const condition = Object.values(schema.yesText).find(([yesKey, textKey]) => textKey === key);
  return condition && !truthy(get(data, condition[0])) ? '' : get(data, key);
}

function drawText(page, value, x, y, font, size, maxWidth, key, form) {
  const text = clean(value);
  if (!text) return;
  try {
    if (maxWidth && font.widthOfTextAtSize(text, size) > maxWidth) throw new FieldFitError(key, form);
    page.drawText(text, { x, y, size, font, color: rgb(0, 0, 0) });
  } catch (error) {
    if (error instanceof FieldFitError) throw error;
    throw new Error(`${key} contains characters the PDF font cannot render. Use supported text or review the source.`);
  }
}

export function diagnosisPrintDetails(data, assets, font, item) {
  const selected = get(data, 'clinical.primary_diagnosis');
  const code = diagnosisCode(selected) || diagnosisCode(get(data, 'clinical.icd_code'));
  if (!selected && !code) return { code: '', description: '', lines: [], size: item.size || 8 };
  const description = assets.diagnosisDescriptions.descriptions[code];
  if (!description) throw new Error(`Diagnosis ${code || selected} has no official short description in the bundled ICD-10-CM catalog. Select a listed diagnosis.`);
  const baseSize = item.size || 8;
  const measuredWidth = font.widthOfTextAtSize(description, baseSize);
  if (measuredWidth <= item.max_width_points) return { code, description, lines: [description], size: baseSize };
  const oneLineSize = Math.floor((baseSize * item.max_width_points / measuredWidth) * 100) / 100;
  if (oneLineSize >= 6.5) return { code, description, lines: [description], size: oneLineSize };

  const words = description.split(' ');
  const splits = words.slice(1).map((_, index) => {
    const lines = [words.slice(0, index + 1).join(' '), words.slice(index + 1).join(' ')];
    const width = Math.max(...lines.map((line) => font.widthOfTextAtSize(line, 6.5)));
    return { lines, width };
  });
  if (!splits.length) return { code, description, lines: [description], size: oneLineSize };
  const best = splits.reduce((a, b) => a.width <= b.width ? a : b);
  const size = Math.min(6.5, Math.floor((6.5 * item.max_width_points / best.width) * 100) / 100);
  return { code, description, lines: best.lines, size };
}

function mark(page, x, y, size = 4.6) {
  page.drawRectangle({ x, y, width: size, height: size, color: rgb(0, 0, 0) });
}

const suffixKeys = { jr: 'JR', sr: 'SR', ii: 'II', iii: 'III', iv: 'IV', v: 'V', vi: 'VI' };
const specialKeys = {
  special_population_aot: 'Assisted Outpatient Treatment', special_population_iep: 'IEP required services',
  special_population_governors_homeless: "Governor's Homeless Initiative", special_population_welfare_to_work: 'Welfare-to-Work',
};
const courtKeys = {
  court_temporary_conservatorship: 'Temporary Conservatorship', court_lanterman_petris_short: 'Lanterman-Petris-Short',
  court_murphy: 'Murphy', court_probate: 'Probate', court_pc_2974: 'PC 2974',
  court_representative_payee: 'Representative Payee Without Conservatorship', court_juvenile_dependent: 'Juvenile Court Dependent',
  court_juvenile_status_offender: 'Juvenile Ward Status Offender', court_juvenile_offender: 'Juvenile Ward Juvenile Offender',
  court_status_not_applicable: 'Not Applicable', court_status_unknown_not_reported: 'Unknown/Not Reported',
};

function optionByKey(data, group, slug) {
  const options = get(data, group, []) || [];
  return options.some((value) => {
    const item = normalize(value);
    const key = normalize(slug);
    return item === key || item.startsWith(key) || key.startsWith(item);
  });
}

export function demographicChecked(key, data) {
  const client = data.client || {};
  const eq = (field, value) => lower(client[field]) === value;
  if (key.startsWith('suffix_')) return inGroup(data, 'client.suffix_at_birth', suffixKeys[key.slice(7)]);
  if (key.startsWith('ethnicity_')) {
    const slug = key.slice(10);
    const aliases = { mexican: 'Mexican/Mexican American', middle_eastern_north_african: 'Middle Eastern or North African', unknown_not_reported: 'Unknown/Not Reported' };
    return optionByKey(data, 'client.ethnicity_options', aliases[slug] || slug);
  }
  if (key.startsWith('race_')) {
    const slug = key.slice(5);
    const aliases = { middle_eastern_north_african: 'Middle Eastern or North African', black_african_american: 'Black/African American' };
    return optionByKey(data, 'client.race_options', aliases[slug] || slug);
  }
  if (specialKeys[key]) return optionByKey(data, 'client.special_population_services', specialKeys[key]);
  if (courtKeys[key]) return optionByKey(data, 'client.court_status', courtKeys[key]);
  const simple = {
    hispanic_yes: eq('hispanic_latino_status', 'yes'), hispanic_no: eq('hispanic_latino_status', 'no'),
    hispanic_unknown_not_reported: lower(client.hispanic_latino_status).includes('unknown'),
    same_first_name: truthy(client.same_first_name), same_last_name: truthy(client.same_last_name),
    same_middle_name: truthy(client.same_middle_name),
    no_special_population_services: !client.special_population_services?.length || inGroup(data, 'client.special_population_services', 'No'),
    discharge_acute: truthy(client.discharge_acute), discharge_home: eq('patient_status', 'discharged home'),
    discharge_facility: eq('patient_status', 'discharged to a facility') || truthy(client.discharge_acute) && Boolean(clean(client.discharge_facility)),
    discharge_unknown_not_reported: lower(client.patient_status).includes('unknown') || truthy(client.discharge_unknown_not_reported),
    not_currently_enrolled: truthy(client.not_currently_enrolled),
    court_status_unknown_not_reported: !client.court_status?.length || inGroup(data, 'client.court_status', 'Unknown/Not Reported'),
    phone_mobile: eq('phone_type', 'mobile'), phone_business: eq('phone_type', 'business'), phone_home: eq('phone_type', 'home'),
    do_not_call: truthy(client.do_not_call), do_not_leave_message: truthy(client.do_not_leave_message),
    address_physical: client.address_physical == null || truthy(client.address_physical),
    address_mailing: client.address_mailing == null || truthy(client.address_mailing),
    marital_divorced: eq('marital_status', 'divorced'), marital_domestic_partnership: eq('marital_status', 'domestic partnership'),
    marital_married: eq('marital_status', 'married'), marital_never_married: ['never married', 'single'].includes(lower(client.marital_status)),
    marital_separated: eq('marital_status', 'separated'), marital_unknown: eq('marital_status', 'unknown'),
    marital_widowed: eq('marital_status', 'widowed'),
    sex_male: eq('sex', 'male'), sex_female: eq('sex', 'female'),
    sex_not_listed: ['intersex', 'unknown', 'prefer not to answer', 'not listed'].includes(lower(client.sex)),
    gender_identity_nonbinary: ['non-binary', 'nonbinary'].includes(lower(client.gender_identity)),
    gender_identity_male: eq('gender_identity', 'male'), gender_identity_female: eq('gender_identity', 'female'),
    gender_identity_transgender: eq('gender_identity', 'transgender'),
    gender_identity_transgender_male: eq('gender_identity', 'transgender male'),
    gender_identity_transgender_female: eq('gender_identity', 'transgender female'),
    gender_identity_genderqueer: eq('gender_identity', 'genderqueer'), gender_identity_questioning: eq('gender_identity', 'questioning'),
    gender_identity_prefer_not_to_answer: lower(client.gender_identity).includes('prefer not'),
    gender_identity_other: eq('gender_identity', 'other'), gender_identity_unknown: lower(client.gender_identity).includes('unknown'),
    sexual_orientation_heterosexual: ['heterosexual / straight', 'heterosexual', 'straight'].includes(lower(client.sexual_orientation)),
    sexual_orientation_gay: eq('sexual_orientation', 'gay'), sexual_orientation_lesbian: eq('sexual_orientation', 'lesbian'),
    sexual_orientation_bisexual: eq('sexual_orientation', 'bisexual'), sexual_orientation_questioning: eq('sexual_orientation', 'questioning'),
    sexual_orientation_transgender: eq('sexual_orientation', 'transgender'),
    sexual_orientation_prefer_not_to_answer: lower(client.sexual_orientation).includes('prefer not'),
    sexual_orientation_declined: lower(client.sexual_orientation).includes('declined'),
    sexual_orientation_unknown: lower(client.sexual_orientation).includes('unknown'),
    military_no: eq('military_status', 'no'), veteran_no: eq('veteran_status', 'no'),
  };
  return Boolean(simple[key]);
}

function demographicValue(key, data, schema) {
  const client = data.client || {};
  if (key === 'date_of_completion') return get(data, 'provider.date');
  if (key === 'full_name') return patientName(data, '');
  if (key === 'current_first_name') return truthy(client.same_first_name) ? '' : client.first_name;
  if (key === 'current_last_name') return truthy(client.same_last_name) ? '' : client.last_name;
  if (key === 'current_middle_name') return truthy(client.same_middle_name) ? '' : client.middle_name;
  return conditionalValue(data, `client.${key}`, schema);
}

export async function makeDemographic(data, assets) {
  const doc = await PDFDocument.load(assets.demographicPdf);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const [key, fieldName] of Object.entries(assets.demographicMap.text_fields)) {
    if (key === 'phone') continue;
    const value = demographicValue(key, data, assets.schema);
    const widget = assets.widgets[fieldName]?.[0];
    if (!widget || !value) continue;
    const [left, bottom, right, top] = widget.rect;
    const fit = assets.fitSpec.demographic[key];
    const x = fit?.x ?? left + 2;
    const width = fit?.max_width_points ?? right - left - 4;
    const size = fit?.font_size ?? 8;
    const y = fit ? fit.y + (fit.height - size) / 2 : bottom + (top - bottom - size) / 2;
    drawText(doc.getPage(widget.page), value, x, y, font, size, width, `client.${key}`, 'Demographic');
  }
  if (get(data, 'client.phone')) {
    const type = lower(get(data, 'client.phone_type'));
    const fieldName = type === 'business' ? 'Text1a' : type === 'home' ? 'Text1b' : 'Text1';
    const widget = assets.widgets[fieldName]?.[0];
    if (widget) {
      const [left, bottom, right, top] = widget.rect;
      drawText(doc.getPage(widget.page), get(data, 'client.phone'), left + 2, bottom + (top - bottom - 8) / 2, font, 8, right - left - 4, 'client.phone', 'Demographic');
    }
  }
  for (const [key, fieldName] of Object.entries(assets.demographicMap.checkbox_fields)) {
    if (!demographicChecked(key, data)) continue;
    const widgets = assets.widgets[fieldName] || [];
    const target = ['military_no', 'veteran_no'].includes(key) ? widgets.find((widget) => widget.states.includes('No')) : widgets[0];
    if (!target) continue;
    const [left, bottom, right, top] = target.rect;
    const size = Math.min(4.5, right - left - 2, top - bottom - 2);
    mark(doc.getPage(target.page), left + (right - left - size) / 2, bottom + (top - bottom - size) / 2, size);
  }
  return new Uint8Array(await doc.save());
}

export function oarMark(key, data) {
  const c = data.clinical || {};
  const client = data.client || {};
  const eq = (field, value) => lower(c[field]) === value;
  const selectedRisk = (type, value) => (c.risk?.[type] || []).some((item) => lower(item) === value);
  const hasMeds = ['medication_1_name', 'medication_2_name', 'medication_3_name', 'medications'].some((item) => Boolean(clean(c[item])));
  const group = truthy(c.group_therapy);
  const rules = {
    initial_request: lower(c.request_type).includes('initial'), continuing_request: lower(c.request_type).includes('continuing'),
    gender_male: lower(client.sex) === 'male', gender_female: lower(client.sex) === 'female',
    gender_other: ['other', 'intersex', 'unknown', 'prefer not to answer'].includes(lower(client.sex)),
    living_homeless: lower(client.living_situation) === 'homeless', living_alone: lower(client.living_situation) === 'alone',
    living_ilf: lower(client.living_situation) === 'ilf', living_board_care: ['board and care', 'b&c'].includes(lower(client.living_situation)),
    living_snf: lower(client.living_situation) === 'snf', living_other: lower(client.living_situation) === 'other',
    regional_center_yes: eq('regional_center_client', 'yes'), regional_center_no: lower(c.regional_center_client || 'No') === 'no',
    justice_na: !truthy(c.justice_system_involvement_yes), justice_yes: truthy(c.justice_system_involvement_yes),
    cfwb_yes: truthy(c.cfwb_referral_yes), cfwb_no: !truthy(c.cfwb_referral_yes),
    problem_list_reviewed: lower(c.problem_list_status).includes('review'), problem_list_no_changes: lower(c.problem_list_status).includes('no change'),
    impairment_social_yes: truthy(c.impairment_social), impairment_social_no: !truthy(c.impairment_social),
    impairment_occupational_yes: truthy(c.impairment_occupational), impairment_occupational_no: !truthy(c.impairment_occupational),
    impairment_other_yes: truthy(c.impairment_activities), impairment_other_no: !truthy(c.impairment_activities),
    deterioration_yes: truthy(c.impairment_deterioration), deterioration_no: !truthy(c.impairment_deterioration),
    developmental_yes: truthy(c.impairment_developmental), developmental_no: !truthy(c.impairment_developmental),
    trauma_yes: truthy(c.trauma_yes), trauma_no: !truthy(c.trauma_yes),
    substance_no: lower(c.substance_use).startsWith('no'), substance_history: lower(c.substance_use).startsWith('history'),
    substance_current: lower(c.substance_use).startsWith('current'),
    suicidal_no: selectedRisk('suicidal', 'no'), suicidal_ideation: selectedRisk('suicidal', 'ideation'),
    suicidal_plan: selectedRisk('suicidal', 'plan'), suicidal_intent: selectedRisk('suicidal', 'intent'),
    suicidal_history_of_harm: selectedRisk('suicidal', 'history of harming self'),
    homicidal_no: selectedRisk('homicidal', 'no'), homicidal_ideation: selectedRisk('homicidal', 'ideation'),
    homicidal_plan: selectedRisk('homicidal', 'plan'), homicidal_intent: selectedRisk('homicidal', 'intent'),
    homicidal_history_of_harm: selectedRisk('homicidal', 'history of harming others'),
    no_medications: truthy(c.no_medications) && !hasMeds,
    interpreter_no: !truthy(c.interpreter_needed_yes) && lower(c.interpreter_needed || 'No') === 'no',
    interpreter_yes: truthy(c.interpreter_needed_yes) || eq('interpreter_needed', 'yes'),
    group_therapy: group,
    tcm_medical: truthy(c.tcm_medical), tcm_social: truthy(c.tcm_social),
    tcm_educational: truthy(c.tcm_educational), tcm_other: truthy(c.tcm_other),
  };
  if (key.startsWith('employment_')) return eq('employment_status', key.slice(11).replaceAll('_', ' '));
  return Boolean(rules[key]);
}

function oarText(item, data, schema) {
  if ('literal' in item) return item.literal;
  if (item.key === 'client.full_name') return patientName(data, '');
  if (item.key === 'client.ethnicity') return (get(data, 'client.ethnicity_options', []) || []).join('; ') || get(data, item.key);
  if (item.key === 'clinical.icd_code') return diagnosisCode(get(data, 'clinical.primary_diagnosis')) || diagnosisCode(get(data, item.key));
  return conditionalValue(data, item.key, schema);
}

export async function makeOar(data, assets, signatureFile) {
  const doc = await PDFDocument.load(assets.oarPdf);
  const normal = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  for (const item of assets.oarMap.marks) if (oarMark(item.key, data)) mark(doc.getPage(item.page), item.x, item.y, item.size || 4.6);
  for (const item of assets.oarMap.text) {
    if (item.key === 'clinical.primary_diagnosis') {
      const { lines, size } = diagnosisPrintDetails(data, assets, bold, item);
      lines.forEach((line, index) => drawText(doc.getPage(item.page), line, item.x,
        item.y + (lines.length === 2 ? 3.5 - index * 7 : 0), bold, size,
        item.max_width_points, item.key, 'OAR'));
      continue;
    }
    const value = oarText(item, data, assets.schema);
    drawText(doc.getPage(item.page), value, item.x, item.y, item.bold ? bold : normal, item.size || 8,
      item.max_width_points, item.key || 'OAR text', 'OAR');
  }
  if (signatureFile) {
    const bytes = new Uint8Array(await signatureFile.arrayBuffer());
    const image = signatureFile.type === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const scale = Math.min(78 / image.width, 20 / image.height);
    const width = image.width * scale;
    const height = image.height * scale;
    doc.getPage(1).drawImage(image, { x: 132 + (78 - width) / 2, y: 310.5 + (20 - height) / 2, width, height });
  }
  return new Uint8Array(await doc.save());
}

export async function makeTimeliness(data, assets) {
  const doc = await PDFDocument.load(assets.timelinessPdf);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const c = data.clinical || {};
  const times = ['first_contact_time', 'first_appointment_offered_time', 'first_appointment_rendered_time'];
  const values = {
    'client.full_name': patientName(data, ''), 'insurance.medi_cal_cin': get(data, 'insurance.medi_cal_cin'),
    'client.dob': get(data, 'client.dob'),
    ...Object.fromEntries(Object.keys(assets.timelinessMap.text).filter((key) => key.startsWith('clinical.')).map((key) => [key, conditionalValue(data, key, assets.schema)])),
    ...Object.fromEntries(Object.keys(assets.timelinessMap.text).filter((key) => key.startsWith('provider.')).map((key) => [key, get(data, key)])),
  };
  for (const key of times) values[`clinical.${key}`] = clean(values[`clinical.${key}`]).replace(/\s*(am|pm)$/i, '');
  for (const [key, [x, y, width]] of Object.entries(assets.timelinessMap.text)) drawText(doc.getPage(0), values[key], x, y, font, 8, width, key, 'Timeliness');
  const choice = (key) => lower(c[key]);
  const isTime = (key, suffix) => lower(c[key]).endsWith(suffix);
  const follow = choice('follow_up_appointment_offered') || (c.follow_up_offered_date ? 'yes' : '');
  const marks = {
    urgent_yes: choice('urgent_request') === 'yes', urgent_no: choice('urgent_request') === 'no',
    contact_am: isTime('first_contact_time', 'am'), contact_pm: isTime('first_contact_time', 'pm'),
    offered_am: isTime('first_appointment_offered_time', 'am'), offered_pm: isTime('first_appointment_offered_time', 'pm'),
    rendered_am: isTime('first_appointment_rendered_time', 'am'), rendered_pm: isTime('first_appointment_rendered_time', 'pm'),
    delayed_yes: choice('delayed_access') === 'yes', delayed_no: choice('delayed_access') === 'no',
    follow_up_yes: follow === 'yes', follow_up_no: follow === 'no', follow_up_na: ['n/a', 'na'].includes(follow),
    follow_up_delayed_yes: choice('follow_up_delayed_access') === 'yes', follow_up_delayed_no: choice('follow_up_delayed_access') === 'no',
    extended_wait_yes: choice('extended_wait_clinically_appropriate') === 'yes',
    extended_wait_no: choice('extended_wait_clinically_appropriate') === 'no',
    out_of_network_yes: truthy(c.out_of_network_referral), out_of_network_no: ['no', 'false', '0'].includes(choice('out_of_network_referral')),
  };
  for (const [key, [x, y]] of Object.entries(assets.timelinessMap.marks)) if (marks[key]) mark(doc.getPage(0), x, y, 5);
  return new Uint8Array(await doc.save());
}

export function archiveFiles(files) {
  return zipSync(Object.fromEntries(files.map(([name, bytes]) => [name, bytes])), { level: 6 });
}

export function jsonBytes(data) {
  return strToU8(JSON.stringify(data, null, 2));
}

export async function generateAll(data, signatureFile) {
  const assets = await loadResources();
  return [
    ['Demographic Form.pdf', await makeDemographic(data, assets)],
    ['OAR Psychotherapy.pdf', await makeOar(data, assets, signatureFile)],
    ['Psychotherapy Timeliness Record.pdf', await makeTimeliness(data, assets)],
  ];
}
