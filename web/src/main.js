import './style.css';
import { createIcons, ClipboardList, Menu, Upload, Download, FileText, FileArchive, Trash2, PenLine, Undo2 } from 'lucide';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { unzipSync, strFromU8 } from 'fflate';
import { blankData, conditionalConflicts, diagnosisCode, diagnosisConflict, get, isYes, mergeImported, missingRequired, patientName, toISO, updateField } from './data.js';
import { archiveFiles, generateAll, jsonBytes, loadResources } from './pdf.js';
import { optumHandbookCategory, optumHandbookUrl } from './optum.js';
import { bindSignatureCanvas, drawSignature, drawnSignatureFile } from './signature.js';

const icons = { ClipboardList, Menu, Upload, Download, FileText, FileArchive, Trash2, PenLine, Undo2 };
const root = `${import.meta.env.BASE_URL}forms/`;
const schema = await fetch(`${root}schema.json`).then((response) => {
  if (!response.ok) throw new Error('Could not load the form schema');
  return response.json();
});
const assets = await loadResources();
const metricsDoc = await PDFDocument.create();
const fonts = {
  normal: await metricsDoc.embedFont(StandardFonts.Helvetica),
  bold: await metricsDoc.embedFont(StandardFonts.HelveticaBold),
};
const sections = schema.sections.filter(([name]) => name !== 'Output');
const yesTextFields = new Set([...sections.flatMap(([, fields]) => fields), ...schema.optionalOarServiceFields]
  .filter(([, , kind]) => kind === 'yes_text').map(([key]) => key));
const state = {
  data: blankData(), section: 0, signature: null, signatureMode: 'upload', signatureStrokes: [],
  sources: [], sourcesOpen: false, results: [], busy: false,
};
const app = document.querySelector('#app');

function node(tag, className = '', text = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function icon(name) {
  const element = node('i');
  element.dataset.lucide = name;
  return element;
}

function button(label, iconName, onClick, className = '') {
  const element = node('button', `button ${className}`);
  element.type = 'button';
  if (iconName) element.append(icon(iconName));
  if (label) element.append(node('span', '', label));
  element.addEventListener('click', onClick);
  return element;
}

function refreshIcons() { createIcons({ icons, attrs: { 'stroke-width': 1.8 } }); }

function notice(message, error = false) {
  document.querySelector('.toast')?.remove();
  const toast = node('div', `toast${error ? ' error' : ''}`, message);
  toast.setAttribute('role', error ? 'alert' : 'status');
  document.body.append(toast);
  setTimeout(() => toast.remove(), 6500);
}

function fileName(value) {
  return String(value).replace(/[<>:"/\\|?*\x00-\x1f]/g, '').trim().slice(0, 100) || 'Unnamed patient';
}

function download(bytes, name, mime) {
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = node('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function sectionTitle(name) { return name.replace(/^Demographic - /, 'Demographics / ').replace(/^OAR - /, 'OAR / '); }

function fieldSpec(key) {
  const specs = [];
  const effectiveKey = yesTextFields.has(key) ? schema.yesText[key]?.[1] || key : key;
  for (const form of ['demographic', 'oar', 'timeliness']) {
    const found = assets.fitSpec[form]?.[effectiveKey];
    if (found) specs.push({ form, ...found });
  }
  if (!assets.fitSpec.oar?.[effectiveKey]) {
    const item = assets.oarMap.text.find((entry) => entry.key === effectiveKey);
    if (item) specs.push({ form: 'oar', font: item.bold ? 'Helvetica-Bold' : 'Helvetica',
      font_size: item.size || 8, max_width_points: item.max_width_points, example_fit_chars: item.max_chars });
  }
  if (key === 'client.ethnicity_options') {
    const found = assets.fitSpec.oar?.['client.ethnicity'];
    if (found) specs.push({ form: 'oar', ...found });
  }
  return specs;
}

function fitStatus(key, value) {
  const text = Array.isArray(value) ? value.join('; ') : String(value ?? '').replace(/\s+/g, ' ').trim();
  const specs = fieldSpec(key);
  if (!specs.length || !text) return { over: false, hint: specs[0]?.example_fit_chars || '' };
  const over = specs.some((spec) => {
    try {
      const font = spec.font?.includes('Bold') ? fonts.bold : fonts.normal;
      return font.widthOfTextAtSize(text, spec.font_size || 8) > spec.max_width_points;
    } catch { return true; }
  });
  return { over, hint: Math.min(...specs.map((spec) => spec.example_fit_chars || 999)) };
}

function missingKeys() { return new Set(missingRequired(state.data, schema).map(([key]) => key)); }

function refreshFieldStatus() {
  const missing = missingKeys();
  document.querySelectorAll('.field[data-key]').forEach((field) => {
    const key = field.dataset.key;
    field.classList.toggle('missing', missing.has(key));
    if (key === 'clinical.primary_diagnosis') {
      const selected = get(state.data, key);
      const code = diagnosisCode(selected);
      const category = optumHandbookCategory(code);
      const status = field.querySelector('.diagnosis-status');
      const badge = status.querySelector('.diagnosis-badge');
      const select = field.querySelector('select');
      status.hidden = !selected;
      badge.textContent = !code ? 'Select a coded diagnosis to generate PDFs'
        : category ? `Optum handbook-listed: ${category}` : 'Not in a handbook-listed category';
      badge.classList.toggle('listed', Boolean(category));
      select.classList.toggle('optum-listed', Boolean(category));
    }
    const counter = field.querySelector('.counter');
    if (!counter) return;
    const value = get(state.data, yesTextFields.has(key) ? schema.yesText[key]?.[1] || key : key);
    const status = fitStatus(key, value);
    const length = Array.isArray(value) ? value.join('; ').length : String(value ?? '').length;
    counter.textContent = status.hint ? `${length} / ~${status.hint}` : `${length}`;
    counter.classList.toggle('over', status.over);
    counter.title = status.over ? 'Exceeds measured PDF field width' : 'Approximate characters; exact fit is measured by PDF text width';
  });
  document.querySelector('.patient-mini strong').textContent = patientName(state.data);
  document.querySelectorAll('.nav button').forEach((button, index) => {
    const count = sections[index][1].filter(([key]) => missing.has(key)).length;
    button.querySelector('.count')?.remove();
    if (count) button.append(node('span', 'count', String(count)));
  });
}

function update(key, value, rerender = false) {
  updateField(state.data, key, value);
  state.results = [];
  if (rerender) renderSection();
  else {
    for (const dependent of ['client.age', 'client.name_at_birth_first', 'client.name_at_birth_last',
      'clinical.first_appointment_rendered_date', 'clinical.follow_up_offered_date',
      'clinical.follow_up_rendered_date', 'clinical.sessions_begin_date', 'clinical.problem_list_date']) {
      const control = document.querySelector(`[data-control="${dependent}"]`);
      if (control) control.value = control.type === 'date' ? toISO(get(state.data, dependent)) : get(state.data, dependent);
    }
    refreshFieldStatus();
    renderResults();
  }
}

function makeTextControl(key, kind) {
  const value = get(state.data, key);
  const extended = schema.extendedTextFields.includes(key);
  const options = schema.choices[key];
  if (key.endsWith('_time')) {
    const select = node('select');
    select.dataset.control = key;
    select.append(new Option('Select time', ''));
    for (let hour = 0; hour < 24; hour++) for (const minute of [0, 15, 30, 45]) {
      const label = `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'am' : 'pm'}`;
      select.append(new Option(label, label));
    }
    select.value = value || '';
    select.addEventListener('change', () => update(key, select.value));
    return select;
  }
  if (options?.length > 6 || key === 'clinical.primary_diagnosis') {
    const select = node('select');
    select.dataset.control = key;
    for (const option of new Set(options)) {
      const entry = new Option(option || 'Select...', option);
      if (key === 'clinical.primary_diagnosis' && optumHandbookCategory(diagnosisCode(option))) entry.className = 'optum-listed-option';
      select.append(entry);
    }
    if (value && !options.includes(value)) select.append(new Option(value, value));
    select.value = value || '';
    select.addEventListener('change', () => update(key, select.value));
    return select;
  }
  if (options && options.length > 1) return makeChoiceControl(key, options.filter(Boolean));
  if (kind === 'date') {
    const input = node('input');
    input.type = 'date';
    input.dataset.control = key;
    input.value = toISO(value);
    input.addEventListener('change', () => update(key, input.value ? `${input.value.slice(5, 7)}/${input.value.slice(8, 10)}/${input.value.slice(0, 4)}` : ''));
    return input;
  }
  const input = node(extended ? 'textarea' : 'input');
  if (!extended) input.type = 'text';
  input.dataset.control = key;
  input.value = value || '';
  if (key === 'client.age') input.readOnly = true;
  else input.addEventListener('input', () => update(key, input.value));
  return input;
}

function makeChoiceControl(key, options) {
  const wrapper = node('div', options.length > 6 ? 'check-grid' : 'choice-list');
  const value = get(state.data, key);
  for (const option of options) {
    const label = node('label');
    const input = node('input');
    input.type = 'radio';
    input.name = key;
    input.value = option;
    input.checked = String(value).toLowerCase() === option.toLowerCase();
    input.addEventListener('change', () => update(key, option));
    label.append(input, node('span', '', option));
    wrapper.append(label);
  }
  return wrapper;
}

function makeGroupControl(key) {
  const options = schema.checkGroups[key] || [];
  const wrapper = node('div', 'check-grid');
  const selected = get(state.data, key, []) || [];
  for (const option of options) {
    const label = node('label');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = selected.includes(option);
    input.addEventListener('change', () => {
      let next = [...(get(state.data, key, []) || [])];
      if (input.checked) next.push(option);
      else next = next.filter((item) => item !== option);
      if (input.checked && option !== 'No') next = next.filter((item) => item !== 'No');
      if (input.checked && option === 'No') next = ['No'];
      update(key, next, true);
    });
    label.append(input, node('span', '', option));
    wrapper.append(label);
  }
  return wrapper;
}

function makeYesTextControl(key) {
  const [yesKey, textKey] = schema.yesText[key];
  const wrapper = node('div', 'yes-text');
  const label = node('label', 'toggle-row');
  const check = node('input');
  check.type = 'checkbox';
  check.checked = isYes(get(state.data, yesKey));
  check.addEventListener('change', () => {
    update(yesKey, check.checked);
    input.disabled = !check.checked;
    if (!check.checked) {
      input.value = '';
      update(textKey, '');
    }
  });
  label.append(check, node('span', '', 'Yes'));
  const input = node('input');
  input.type = 'text';
  input.value = get(state.data, textKey);
  input.disabled = !check.checked;
  input.setAttribute('aria-label', `${key} details`);
  input.addEventListener('input', () => update(textKey, input.value));
  wrapper.append(label, input);
  return wrapper;
}

function makeField([key, label, kind]) {
  const field = node('div', 'field');
  field.dataset.key = key;
  if (schema.extendedTextFields.includes(key) || key.endsWith('_options') || key === 'client.race_options' || key === 'client.court_status' || key === 'client.special_population_services') field.classList.add('wide');
  const header = node('div', 'field-header');
  const title = node('label', 'field-label', label);
  if (schema.required[key]) title.append(node('span', 'required-star', '*'));
  header.append(title);
  if (key !== 'clinical.primary_diagnosis' && (schema.extendedTextFields.includes(key) || fieldSpec(key).length)) header.append(node('span', 'counter'));
  field.append(header);
  let control;
  if (kind === 'checkgroup') control = makeGroupControl(key);
  else if (kind === 'check_choice') control = makeChoiceControl(key, schema.checkChoices[key] || schema.choices[key] || []);
  else if (kind === 'yes_text') control = makeYesTextControl(key);
  else if (kind === 'bool') {
    control = node('label', 'toggle-row');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = isYes(get(state.data, key));
    input.addEventListener('change', () => update(key, input.checked));
    control.append(input, node('span', '', 'Yes'));
  } else control = makeTextControl(key, kind);
  field.append(control);
  if (key === 'clinical.primary_diagnosis') {
    const status = node('div', 'diagnosis-status');
    status.setAttribute('aria-live', 'polite');
    const badge = node('span', 'diagnosis-badge');
    const link = node('a', '', 'Optum handbook');
    link.href = optumHandbookUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    status.append(badge, link, node('small', '', 'Category listing is not a payment determination.'));
    field.append(status);
  }
  return field;
}

function renderSection() {
  const [name, fields] = sections[state.section];
  document.querySelector('#section-title').textContent = sectionTitle(name);
  document.querySelector('#section-meta').textContent = `${state.section + 1} of ${sections.length}`;
  const container = document.querySelector('#section-fields');
  container.replaceChildren();
  const grid = node('div', 'field-grid');
  for (const item of fields) grid.append(makeField(item));
  container.append(grid);
  if (name === 'OAR - Services') {
    const details = node('details', 'subsection');
    const summary = node('summary', '', 'Additional OAR services');
    const extra = node('div', 'field-grid');
    for (const item of schema.optionalOarServiceFields) extra.append(makeField(item));
    details.append(summary, extra);
    container.append(details);
  }
  if (name === 'Provider') renderSourcePanel(container);
  document.querySelectorAll('.nav button').forEach((button, index) => button.classList.toggle('active', index === state.section));
  document.querySelector('#prev-section').disabled = state.section === 0;
  document.querySelector('#next-section').disabled = state.section === sections.length - 1;
  refreshFieldStatus();
  refreshIcons();
}

function renderSourcePanel(container) {
  const signature = node('section', 'signature-panel');
  const heading = node('div', 'signature-heading');
  heading.append(node('h2', '', 'Provider signature'));
  const modes = node('div', 'signature-modes');
  for (const [mode, label, symbol] of [['upload', 'Upload image', 'Upload'], ['draw', 'Draw', 'PenLine']]) {
    const choice = button(label, symbol, () => {
      state.signatureMode = mode;
      renderSection();
    }, mode === state.signatureMode ? 'active' : '');
    choice.setAttribute('aria-pressed', String(mode === state.signatureMode));
    modes.append(choice);
  }
  heading.append(modes);
  signature.append(heading);
  if (state.signatureMode === 'upload') {
    const upload = node('div', 'signature-upload');
    const input = node('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg';
    input.setAttribute('aria-label', 'Provider signature image');
    input.addEventListener('change', () => {
      state.signature = input.files?.[0] || null;
      state.results = [];
      renderSection();
      renderResults();
    });
    upload.append(input);
    if (state.signature) {
      upload.append(node('span', 'file-name', state.signature.name));
      const clear = button('', 'Trash2', () => {
        state.signature = null;
        state.results = [];
        renderSection();
        renderResults();
      }, 'icon');
      clear.title = 'Remove signature image';
      clear.setAttribute('aria-label', 'Remove signature image');
      upload.append(clear);
    }
    signature.append(upload);
  } else {
    const canvas = node('canvas', 'signature-canvas');
    canvas.width = 800;
    canvas.height = 260;
    canvas.setAttribute('aria-label', 'Draw provider signature');
    bindSignatureCanvas(canvas, state.signatureStrokes, () => {
      state.results = [];
      renderResults();
    });
    const actions = node('div', 'signature-actions');
    const undo = button('Undo', 'Undo2', () => {
      state.signatureStrokes.pop();
      drawSignature(canvas, state.signatureStrokes);
      undo.disabled = state.signatureStrokes.length === 0;
      state.results = [];
      renderResults();
    });
    undo.disabled = state.signatureStrokes.length === 0;
    const clear = button('Clear', 'Trash2', () => {
      state.signatureStrokes.length = 0;
      drawSignature(canvas, state.signatureStrokes);
      undo.disabled = true;
      state.results = [];
      renderResults();
    });
    canvas.addEventListener('pointerdown', () => { undo.disabled = false; });
    actions.append(undo, clear);
    signature.append(canvas, actions);
  }
  container.append(signature);

  const details = node('details', 'subsection');
  details.open = state.sourcesOpen;
  details.addEventListener('toggle', () => { state.sourcesOpen = details.open; });
  details.append(node('summary', '', 'Supporting documents (intake ZIP)'));
  const inner = node('div', 'source-panel');
  const sourceRow = node('div', 'source-row');
  const sourceInput = node('input');
  sourceInput.type = 'file';
  sourceInput.multiple = true;
  sourceInput.accept = 'image/*,.pdf,.txt,.docx';
  sourceInput.setAttribute('aria-label', 'Supporting documents');
  sourceInput.addEventListener('change', () => { state.sources.push(...sourceInput.files); renderSection(); });
  sourceRow.append(node('label', 'field-label', 'Add documents'), sourceInput);
  inner.append(sourceRow);
  const list = node('ul', 'source-list');
  for (const [index, file] of state.sources.entries()) {
    const item = node('li');
    const remove = button('', 'Trash2', () => { state.sources.splice(index, 1); renderSection(); }, 'icon');
    remove.title = `Remove ${file.name}`;
    remove.setAttribute('aria-label', `Remove ${file.name}`);
    item.append(node('span', '', file.name), remove);
    list.append(item);
  }
  inner.append(list);
  details.append(inner);
  container.append(details);
}

function renderResults() {
  const panel = document.querySelector('#results');
  panel.replaceChildren();
  if (!state.results.length) return;
  panel.append(node('h2', '', 'Generated forms'));
  const list = node('div');
  for (const [name, bytes] of state.results) {
    const row = node('div', 'result-row');
    const title = node('span');
    title.append(icon('FileText'), node('span', '', name));
    row.append(title, button('Download', 'Download', () => download(bytes, `${fileName(patientName(state.data))} - ${name}`, 'application/pdf')));
    list.append(row);
  }
  panel.append(list);
  panel.append(button('Download all PDFs', 'FileArchive', () => {
    const folder = fileName(patientName(state.data));
    const zipped = archiveFiles(state.results.map(([name, bytes]) => [`${folder}/${name}`, bytes]));
    download(zipped, `${folder} - forms.zip`, 'application/zip');
  }, 'primary'));
  refreshIcons();
}

async function generate() {
  const missing = missingRequired(state.data, schema);
  const conflicts = conditionalConflicts(state.data, schema);
  if (conflicts.length) {
    notice(`Review unchecked detail fields before generating: ${conflicts.join(', ')}.`, true);
    return;
  }
  if (state.busy) return;
  state.busy = true;
  document.querySelector('#generate').disabled = true;
  try {
    const signature = state.signatureMode === 'draw' ? await drawnSignatureFile(state.signatureStrokes) : state.signature;
    state.results = await generateAll(state.data, signature);
    renderResults();
    document.querySelector('#results').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    notice(missing.length ? `Three PDFs generated; ${missing.length} required fields remain blank.` : 'Three PDFs generated on this computer.', missing.length > 0);
  } catch (error) { notice(error.message || String(error), true); }
  finally { state.busy = false; document.querySelector('#generate').disabled = false; }
}

async function importFiles(file) {
  if (!file) return;
  try {
    let input;
    let sources = [];
    if (/\.zip$/i.test(file.name)) {
      const entries = unzipSync(new Uint8Array(await file.arrayBuffer()));
      const json = Object.entries(entries).find(([name]) => /(^|\/)patient_input\.json$/i.test(name)) || Object.entries(entries).find(([name]) => /\.json$/i.test(name));
      if (!json) throw new Error('ZIP has no JSON intake file.');
      input = JSON.parse(strFromU8(json[1]));
      sources = Object.entries(entries).filter(([name]) => !name.endsWith('/') && name !== json[0]).map(([name, bytes]) => new File([bytes], name.split('/').at(-1)));
    } else input = JSON.parse(await file.text());
    const conflict = diagnosisConflict(input);
    state.data = mergeImported(input);
    state.sources = sources;
    state.signature = null;
    state.signatureMode = 'upload';
    state.signatureStrokes = [];
    state.sourcesOpen = false;
    state.results = [];
    state.section = 0;
    renderSection();
    renderResults();
    const conditional = conditionalConflicts(state.data, schema);
    const messages = [conflict && `Intake ICD code ${conflict.stored} differed from selected diagnosis ${conflict.selected}; using ${conflict.selected}.`,
      conditional.length && `Review unchecked detail fields: ${conditional.join(', ')}.`].filter(Boolean);
    notice(messages.join(' ') || 'Intake data loaded.', messages.length > 0);
  } catch (error) { notice(`Could not open intake: ${error.message}`, true); }
}

async function exportPacket() {
  try {
    const folder = fileName(patientName(state.data));
    const data = structuredClone(state.data);
    delete data.paths;
    data.attachments = { source_files: state.sources.map((file) => `source_files/${file.name}`) };
    const files = [[`${folder}/patient_input.json`, jsonBytes(data)]];
    for (const file of state.sources) files.push([`${folder}/source_files/${fileName(file.name)}`, new Uint8Array(await file.arrayBuffer())]);
    download(archiveFiles(files), `${folder} - intake.zip`, 'application/zip');
  } catch (error) { notice(error.message, true); }
}

function renderShell() {
  app.innerHTML = `<div class="app-shell"><aside class="sidebar"><div class="brand"><i data-lucide="ClipboardList"></i><span>FormFiller</span></div><div class="patient-mini"><small>Current patient</small><strong></strong></div><nav class="nav" aria-label="Form sections"></nav><div class="sidebar-bottom">Local browser session</div></aside><main class="main"><header class="toolbar"><div class="toolbar-left"><button class="button icon menu-toggle" id="menu" type="button" title="Sections" aria-label="Sections"><i data-lucide="Menu"></i></button><div><div class="toolbar-title">Patient forms</div><div class="toolbar-subtitle">Demographic / OAR / Timeliness</div></div></div><div class="toolbar-actions"><button class="button hide-small" id="import" type="button" title="Import JSON or intake ZIP"><i data-lucide="Upload"></i>Import intake</button><button class="button hide-small" id="export" type="button"><i data-lucide="FileArchive"></i>Export intake</button><button class="button primary" id="generate" type="button"><i data-lucide="FileText"></i>Generate PDFs</button></div></header><div class="content"><div class="section-heading"><h1 id="section-title"></h1><span class="heading-meta" id="section-meta"></span></div><div id="section-fields"></div><div class="footer-actions"><button class="button" id="prev-section" type="button">Previous</button><button class="button" id="next-section" type="button">Next</button></div><section class="results" id="results" aria-live="polite"></section></div></main></div><input type="file" id="import-file" accept=".json,.zip,application/json,application/zip" hidden />`;
  const nav = document.querySelector('.nav');
  for (const [index, [name]] of sections.entries()) {
    const entry = node('button', '', sectionTitle(name));
    entry.type = 'button';
    entry.addEventListener('click', () => {
      state.section = index;
      renderSection();
      app.querySelector('.app-shell').classList.remove('nav-open');
    });
    nav.append(entry);
  }
  document.querySelector('#menu').addEventListener('click', () => app.querySelector('.app-shell').classList.toggle('nav-open'));
  document.querySelector('#prev-section').addEventListener('click', () => { state.section--; renderSection(); window.scrollTo(0, 0); });
  document.querySelector('#next-section').addEventListener('click', () => { state.section++; renderSection(); window.scrollTo(0, 0); });
  document.querySelector('#import').addEventListener('click', () => document.querySelector('#import-file').click());
  document.querySelector('#import-file').addEventListener('change', (event) => importFiles(event.target.files?.[0]));
  document.querySelector('#export').addEventListener('click', exportPacket);
  document.querySelector('#generate').addEventListener('click', generate);
  renderSection();
}

renderShell();
