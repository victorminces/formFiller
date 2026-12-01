import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { addDays, ageFromDOB, blankData, conditionalConflicts, diagnosisCode, diagnosisConflict, isYes, mergeImported, missingRequired, patientName, updateField } from '../src/data.js';
import { optumHandbookCategory } from '../src/optum.js';
import { demographicChecked, diagnosisPrintDetails, FieldFitError, makeDemographic, makeOar, makeTimeliness, oarMark } from '../src/pdf.js';

const formUrl = (name) => new URL(`../public/forms/${name}`, import.meta.url);
const json = async (name) => JSON.parse(await readFile(formUrl(name), 'utf8'));
const bytes = async (name) => new Uint8Array(await readFile(formUrl(name)));

const assets = await Promise.all([
  json('schema.json'), json('demographic_2024.json'), json('demographic_widgets.json'), json('oar_psychotherapy_2025.json'),
  json('timeliness_2026.json'), json('diagnosis_short_descriptions.json'), json('field_fit_spec.json'), bytes('demographic_background.pdf'),
  bytes('oar_background.pdf'), bytes('timeliness_template.pdf'),
]).then(([schema, demographicMap, widgets, oarMap, timelinessMap, diagnosisDescriptions, fitSpec, demographicPdf, oarPdf, timelinessPdf]) =>
  ({ schema, demographicMap, widgets, oarMap, timelinessMap, diagnosisDescriptions, fitSpec, demographicPdf, oarPdf, timelinessPdf }));

function sample() {
  const data = blankData(new Date(2026, 4, 8));
  data.client.first_name = 'Sample';
  data.client.last_name = 'Patient';
  data.client.name_at_birth_first = 'Sample';
  data.client.name_at_birth_last = 'Patient';
  data.client.dob = '01/01/1980';
  data.client.age = '46';
  data.client.sex = 'Female';
  data.client.ethnicity_options = ['Korean'];
  data.insurance.medi_cal_cin = '12345678';
  data.clinical.primary_diagnosis = 'PTSD, chronic';
  data.clinical.icd_code = 'F43.12';
  data.clinical.current_symptoms = 'Sleep disturbance and anxiety most days.';
  data.clinical.significant_impairment = 'Difficulty sustaining work and relationships.';
  data.clinical.sessions_begin_date = '05/08/2026';
  data.clinical.first_contact_date = '04/13/2026';
  data.clinical.first_appointment_offered_date = '04/13/2026';
  data.clinical.first_appointment_rendered_date = '04/13/2026';
  data.clinical.follow_up_appointment_offered = 'Yes';
  data.clinical.follow_up_offered_date = '04/20/2026';
  data.clinical.follow_up_rendered_date = '04/20/2026';
  data.clinical.out_of_network_referral = 'No';
  data.provider.name_license = 'Sample Therapist, LCSW';
  data.provider.phone = '555-0100';
  return data;
}

test('linked appointment dates and diagnosis code', () => {
  const data = blankData(new Date(2026, 4, 8));
  updateField(data, 'clinical.first_appointment_offered_date', '04/13/2026');
  assert.equal(data.clinical.first_appointment_rendered_date, '04/13/2026');
  assert.equal(data.clinical.follow_up_rendered_date, '04/20/2026');
  assert.equal(data.clinical.sessions_begin_date, '04/20/2026');
  updateField(data, 'clinical.first_appointment_rendered_date', '04/14/2026');
  assert.equal(data.clinical.sessions_begin_date, '04/21/2026');
  assert.equal(addDays('12/29/2026', 7), '01/05/2027');
  assert.equal(ageFromDOB('01/01/1980', new Date(2026, 4, 8)), '46');
  assert.equal(diagnosisCode('PTSD chronic F43.12'), 'F43.12');
  assert.equal(diagnosisCode('F01.A0 - Vascular dementia'), 'F01.A0');
  assert.equal(diagnosisCode('F17.200 - Nicotine dependence'), 'F17.200');
  assert.equal(diagnosisCode('F31.12345 - Invalid code'), '');
  assert.equal(diagnosisCode('F31.1234A - Invalid code'), '');
});

test('imported diagnosis and ICD code conflicts are reported and normalized', () => {
  const input = { clinical: { primary_diagnosis: 'F43.12 - PTSD, chronic', icd_code: 'F41.1' } };
  assert.deepEqual(diagnosisConflict(input), { selected: 'F43.12', stored: 'F41.1' });
  assert.equal(mergeImported(input, new Date(2026, 11, 1)).clinical.icd_code, 'F43.12');
  assert.equal(diagnosisConflict({ clinical: { primary_diagnosis: 'F43.12 - PTSD, chronic', icd_code: 'F43.12' } }), null);
});

test('Optum handbook category guide excludes the unlisted diagnosis groups', async () => {
  const schema = await json('schema.json');
  const catalog = await json('diagnosis_short_descriptions.json');
  const uncoded = [];
  for (const choice of schema.choices['clinical.primary_diagnosis'].filter(Boolean)) {
    const code = diagnosisCode(choice);
    if (!code) { uncoded.push(choice); continue; }
    assert.ok(catalog.descriptions[code], code);
  }
  assert.deepEqual(uncoded, ['Other']);
  for (const code of ['F43.12', 'F33.1', 'F20.9', 'F84.0', 'F90.2', 'F50.9']) assert.ok(optumHandbookCategory(code), code);
  for (const code of ['F01.A0', 'F06.31', 'F10.20', 'F17.200', 'F51.01', 'F88', 'F60.2', '']) assert.equal(optumHandbookCategory(code), '', code);
});

test('printed text entries have an app input or a documented derived source', () => {
  const fields = new Set([...assets.schema.sections.flatMap(([, entries]) => entries),
    ...assets.schema.optionalOarServiceFields].map(([key]) => key));
  const details = new Set(Object.values(assets.schema.yesText).map(([, textKey]) => textKey));
  const derived = new Set(['client.full_name', 'client.ethnicity', 'clinical.icd_code']);
  for (const item of assets.oarMap.text) {
    assert.ok(fields.has(item.key) || details.has(item.key) || derived.has(item.key), `Unmapped OAR text: ${item.key}`);
    assert.ok(item.max_width_points > 0, item.key);
  }
  for (const [key, [, , width]] of Object.entries(assets.timelinessMap.text)) {
    assert.ok(fields.has(key) || details.has(key) || derived.has(key), `Unmapped Timeliness text: ${key}`);
    assert.ok(width > 0, key);
  }
});

test('all medications entered in the app have an OAR text slot', () => {
  for (const number of [1, 2, 3]) for (const suffix of ['name', 'dosage']) {
    assert.ok(assets.oarMap.text.some(({ key }) => key === `clinical.medication_${number}_${suffix}`));
  }
});

test('unchecked detail fields are identified without discarding imported text', () => {
  const data = mergeImported({ clinical: { trauma_yes: false, trauma_history: 'Prior trauma reported.' } });
  assert.deepEqual(conditionalConflicts(data, assets.schema), ['Trauma/abuse history explanation']);
  data.clinical.trauma_yes = true;
  assert.deepEqual(conditionalConflicts(data, assets.schema), []);
});

test('string No does not become a checked Yes on the app or PDFs', () => {
  assert.equal(isYes('No'), false);
  assert.equal(isYes('false'), false);
  assert.equal(isYes('Yes'), true);
  const data = { client: { do_not_call: 'No', same_first_name: 'No', address_physical: 'No' },
    clinical: { impairment_social: 'No', trauma_yes: 'No', trauma_history: 'Old text', interpreter_needed_yes: 'No' } };
  assert.equal(demographicChecked('do_not_call', data), false);
  assert.equal(demographicChecked('same_first_name', data), false);
  assert.equal(demographicChecked('address_physical', data), false);
  assert.equal(oarMark('impairment_social_yes', data), false);
  assert.equal(oarMark('impairment_social_no', data), true);
  assert.equal(oarMark('trauma_yes', data), false);
  assert.equal(oarMark('trauma_no', data), true);
  assert.equal(oarMark('interpreter_no', data), true);
  const imported = mergeImported({ client: { first_name: 'Current', name_at_birth_first: 'Birth', same_first_name: 'No' } });
  assert.equal(imported.client.name_at_birth_first, 'Birth');
});

test('every listed diagnosis uses the official short description and fits the OAR field', async () => {
  const schema = await json('schema.json');
  const font = await (await PDFDocument.create()).embedFont(StandardFonts.HelveticaBold);
  const item = assets.oarMap.text.find((entry) => entry.key === 'clinical.primary_diagnosis');
  let reduced = 0;
  for (const choice of schema.choices['clinical.primary_diagnosis'].filter(Boolean)) {
    const code = diagnosisCode(choice);
    if (!code) continue;
    const data = { clinical: { primary_diagnosis: choice } };
    const result = diagnosisPrintDetails(data, assets, font, item);
    assert.equal(result.code, code);
    assert.equal(result.description, assets.diagnosisDescriptions.descriptions[code]);
    assert.ok(result.lines.every((line) => font.widthOfTextAtSize(line, result.size) <= item.max_width_points + 0.001), code);
    assert.ok(result.size > 0 && result.size <= item.size, code);
    if (result.size < item.size) reduced++;
  }
  assert.ok(reduced > 0);
  const ptsd = diagnosisPrintDetails({ clinical: { primary_diagnosis: 'F43.12 - PTSD, chronic' } }, assets, font, item);
  assert.equal(ptsd.description, 'Post-traumatic stress disorder, chronic');
  assert.ok(diagnosisPrintDetails({ clinical: { primary_diagnosis: 'F29 - Psychosis, unspecified' } }, assets, font, item).lines.length === 2);
  assert.throws(() => diagnosisPrintDetails({ clinical: { primary_diagnosis: 'F99.99 - Not in catalog' } }, assets, font, item), /no official short description/);
});

test('imported names fill birth names when same-name boxes are selected', () => {
  const data = mergeImported({ client: { first_name: 'Sample', last_name: 'Patient', dob: '01/01/1980' } }, new Date(2026, 4, 8));
  assert.equal(data.client.name_at_birth_first, 'Sample');
  assert.equal(data.client.name_at_birth_last, 'Patient');
  assert.equal(data.client.patient_status, '');
  assert.equal(data.client.age, '46');
});

test('required fields are detected without changing source data', async () => {
  const schema = await json('schema.json');
  const data = sample();
  assert.equal(missingRequired(data, schema).length, 0);
  data.client.first_name = '';
  assert.ok(missingRequired(data, schema).some(([key]) => key === 'client.first_name'));
});

test('missing patient name stays blank in PDF data', () => {
  const data = blankData(new Date(2026, 4, 8));
  assert.equal(patientName(data), 'Unnamed patient');
  assert.equal(patientName(data, ''), '');
});

test('three local PDFs are generated with expected page counts', async () => {
  const data = sample();
  const demographic = await PDFDocument.load(await makeDemographic(data, assets));
  const oar = await PDFDocument.load(await makeOar(data, assets));
  const timeliness = await PDFDocument.load(await makeTimeliness(data, assets));
  assert.equal(demographic.getPageCount(), 2);
  assert.equal(oar.getPageCount(), 2);
  assert.equal(timeliness.getPageCount(), 1);
});

test('overlong narrative is rejected instead of truncated', async () => {
  const data = sample();
  data.clinical.current_symptoms = 'Excessively long clinical sentence. '.repeat(30);
  await assert.rejects(makeOar(data, assets), FieldFitError);
});
