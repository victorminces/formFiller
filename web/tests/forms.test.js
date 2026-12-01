import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { addDays, ageFromDOB, blankData, diagnosisCode, mergeImported, missingRequired, patientName, updateField } from '../src/data.js';
import { diagnosisPrintDetails, FieldFitError, makeDemographic, makeOar, makeTimeliness } from '../src/pdf.js';

const formUrl = (name) => new URL(`../public/forms/${name}`, import.meta.url);
const json = async (name) => JSON.parse(await readFile(formUrl(name), 'utf8'));
const bytes = async (name) => new Uint8Array(await readFile(formUrl(name)));

const assets = await Promise.all([
  json('demographic_2024.json'), json('demographic_widgets.json'), json('oar_psychotherapy_2025.json'),
  json('timeliness_2026.json'), json('diagnosis_short_descriptions.json'), json('field_fit_spec.json'), bytes('demographic_background.pdf'),
  bytes('oar_background.pdf'), bytes('timeliness_template.pdf'),
]).then(([demographicMap, widgets, oarMap, timelinessMap, diagnosisDescriptions, fitSpec, demographicPdf, oarPdf, timelinessPdf]) =>
  ({ demographicMap, widgets, oarMap, timelinessMap, diagnosisDescriptions, fitSpec, demographicPdf, oarPdf, timelinessPdf }));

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
