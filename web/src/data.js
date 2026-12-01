const providerKey = 'formfiller-provider-v1';

export function get(data, key, fallback = '') {
  const value = key.split('.').reduce((current, part) => current?.[part], data);
  return value ?? fallback;
}

export function set(data, key, value) {
  const parts = key.split('.');
  let target = data;
  for (const part of parts.slice(0, -1)) target = target[part] ??= {};
  target[parts.at(-1)] = value;
}

export function formatDate(date) {
  if (!(date instanceof Date) || Number.isNaN(date.valueOf())) return '';
  return `${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}/${date.getFullYear()}`;
}

export function parseDate(value) {
  if (!value) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const parts = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : us ? [Number(us[3]), Number(us[1]), Number(us[2])] : null;
  if (!parts) return null;
  const date = new Date(parts[0], parts[1] - 1, parts[2]);
  return date.getFullYear() === parts[0] && date.getMonth() === parts[1] - 1 && date.getDate() === parts[2] ? date : null;
}

export function toISO(value) {
  const date = parseDate(value);
  return date ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}` : '';
}

export function addDays(value, days) {
  const date = parseDate(value);
  if (!date) return '';
  date.setDate(date.getDate() + days);
  return formatDate(date);
}

export function ageFromDOB(value, now = new Date()) {
  const dob = parseDate(value);
  if (!dob || dob > now) return '';
  return String(now.getFullYear() - dob.getFullYear() - (now.getMonth() < dob.getMonth() || now.getMonth() === dob.getMonth() && now.getDate() < dob.getDate() ? 1 : 0));
}

export function diagnosisCode(value) {
  return String(value || '').match(/(?:^|[^A-Z0-9.])([A-TV-Z]\d{2}(?:\.[A-Z0-9]{1,4})?)(?=$|[^A-Z0-9.])/i)?.[1]?.toUpperCase() || '';
}

export function diagnosisConflict(input) {
  const selected = diagnosisCode(input?.clinical?.primary_diagnosis);
  const stored = diagnosisCode(input?.clinical?.icd_code);
  return selected && stored && selected !== stored ? { selected, stored } : null;
}

export function isYes(value) {
  return value === true || ['yes', 'true', '1'].includes(String(value ?? '').trim().toLowerCase());
}

export function conditionalConflicts(data, schema) {
  return Object.entries(schema.yesText).filter(([, [yesKey, textKey]]) => {
    const detail = get(data, textKey);
    const selected = get(data, yesKey);
    return String(detail ?? '').trim() && !isYes(selected);
  }).map(([, [, , label]]) => label);
}

export function patientName(data, fallback = 'Unnamed patient') {
  return [get(data, 'client.first_name'), get(data, 'client.last_name')].filter(Boolean).join(' ').trim() || fallback;
}

export function loadProviderDefaults() {
  try { return JSON.parse(localStorage.getItem(providerKey) || '{}'); }
  catch { return {}; }
}

export function saveProviderDefaults(data) {
  const values = {};
  for (const key of ['name_license', 'phone', 'fax', 'group_practice_name']) {
    const value = get(data, `provider.${key}`);
    if (value) values[key] = value;
  }
  try { localStorage.setItem(providerKey, JSON.stringify({ ...loadProviderDefaults(), ...values })); }
  catch { /* Data entry remains usable if browser storage is disabled. */ }
}

export function blankData(now = new Date()) {
  return {
    client: {
      first_name: '', last_name: '', middle_name: '', name_at_birth_first: '', name_at_birth_last: '',
      same_first_name: true, same_last_name: true, dob: '', age: '', primary_language: 'English', preferred_language: 'English',
      sex: '', gender_identity: 'Female', military_status: 'No', veteran_status: 'No',
      ethnicity_options: [], race_options: [], special_population_services: ['No'], court_status: ['Unknown/Not Reported'],
      patient_status: '',
    },
    insurance: {},
    clinical: {
      request_type: 'Initial Request', employment_status: 'Unknown', primary_diagnosis: '', icd_code: '',
      problem_list_status: 'Reviewed/updated', problem_list_date: formatDate(now), substance_use: 'No',
      risk: { suicidal: ['No'], homicidal: ['No'] }, no_medications: true,
      interventions: 'ACT', sessions_count: '12', sessions_frequency: 'Once a week',
      referral_source: 'Self', first_contact_time: '11:00 am', first_appointment_offered_time: '11:00 am',
      first_appointment_rendered_time: '11:00 am', urgent_request: 'No', delayed_access: 'No',
      follow_up_delayed_access: 'No', extended_wait_clinically_appropriate: 'No',
    },
    provider: { ...loadProviderDefaults(), date: formatDate(now) },
    paths: {}, attachments: { source_files: [] },
  };
}

export function mergeImported(input, now = new Date()) {
  const fresh = blankData(now);
  for (const section of ['client', 'insurance', 'clinical', 'provider']) {
    if (input?.[section] && typeof input[section] === 'object') fresh[section] = { ...fresh[section], ...input[section] };
  }
  if (input?.clinical?.risk) fresh.clinical.risk = { ...fresh.clinical.risk, ...input.clinical.risk };
  if (typeof fresh.clinical.out_of_network_referral === 'boolean') fresh.clinical.out_of_network_referral = fresh.clinical.out_of_network_referral ? 'Yes' : 'No';
  const selectedCode = diagnosisCode(fresh.clinical.primary_diagnosis);
  if (selectedCode) fresh.clinical.icd_code = selectedCode;
  if (isYes(fresh.client.same_first_name)) fresh.client.name_at_birth_first = fresh.client.first_name;
  if (isYes(fresh.client.same_last_name)) fresh.client.name_at_birth_last = fresh.client.last_name;
  fresh.client.age = ageFromDOB(fresh.client.dob, now);
  fresh.client.full_name = patientName(fresh);
  return fresh;
}

export function updateField(data, key, value) {
  const previous = get(data, key);
  set(data, key, value);
  if (key === 'client.first_name') {
    if (isYes(get(data, 'client.same_first_name')) || !get(data, 'client.name_at_birth_first')) set(data, 'client.name_at_birth_first', value);
  }
  if (key === 'client.last_name') {
    if (isYes(get(data, 'client.same_last_name')) || !get(data, 'client.name_at_birth_last')) set(data, 'client.name_at_birth_last', value);
  }
  if (key === 'client.same_first_name' && value) set(data, 'client.name_at_birth_first', get(data, 'client.first_name'));
  if (key === 'client.same_last_name' && value) set(data, 'client.name_at_birth_last', get(data, 'client.last_name'));
  if (key === 'client.dob') set(data, 'client.age', ageFromDOB(value));
  if (key === 'clinical.primary_diagnosis') set(data, 'clinical.icd_code', diagnosisCode(value));
  if (key === 'clinical.first_appointment_offered_date') {
    if (!get(data, 'clinical.first_appointment_rendered_date') || get(data, 'clinical.first_appointment_rendered_date') === previous) set(data, 'clinical.first_appointment_rendered_date', value);
    if (!get(data, 'clinical.follow_up_offered_date') || get(data, 'clinical.follow_up_offered_date') === addDays(previous, 7)) set(data, 'clinical.follow_up_offered_date', addDays(value, 7));
    if (!get(data, 'clinical.follow_up_rendered_date') || get(data, 'clinical.follow_up_rendered_date') === addDays(previous, 7)) set(data, 'clinical.follow_up_rendered_date', addDays(value, 7));
    if (!get(data, 'clinical.sessions_begin_date') || get(data, 'clinical.sessions_begin_date') === addDays(previous, 7)) set(data, 'clinical.sessions_begin_date', addDays(value, 7));
    if (value && !get(data, 'clinical.follow_up_appointment_offered')) set(data, 'clinical.follow_up_appointment_offered', 'Yes');
  }
  if (key === 'clinical.first_appointment_rendered_date') {
    if (!get(data, 'clinical.sessions_begin_date') || get(data, 'clinical.sessions_begin_date') === addDays(previous, 7)) set(data, 'clinical.sessions_begin_date', addDays(value, 7));
    if (!get(data, 'clinical.follow_up_rendered_date') || get(data, 'clinical.follow_up_rendered_date') === addDays(previous, 7)) set(data, 'clinical.follow_up_rendered_date', addDays(value, 7));
  }
  if (key === 'clinical.follow_up_offered_date' && (!get(data, 'clinical.follow_up_rendered_date') || get(data, 'clinical.follow_up_rendered_date') === previous)) set(data, 'clinical.follow_up_rendered_date', value);
  if (key.startsWith('clinical.medication_') && value) set(data, 'clinical.no_medications', false);
  if (key.startsWith('provider.')) saveProviderDefaults(data);
  if (key === 'provider.date' && get(data, 'clinical.problem_list_date') === previous) set(data, 'clinical.problem_list_date', value);
  set(data, 'client.full_name', patientName(data));
  return data;
}

export function missingRequired(data, schema) {
  return Object.entries(schema.required).filter(([key]) => {
    if (key === 'clinical.first_contact_time' && get(data, 'clinical.urgent_request') !== 'Yes') return false;
    const value = get(data, key);
    return value == null || value === '' || Array.isArray(value) && value.length === 0;
  });
}
