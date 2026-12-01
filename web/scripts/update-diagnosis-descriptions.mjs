import { readFile, writeFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

const archivePath = process.argv[2];
if (!archivePath) throw new Error('Pass the CDC FY2027 ICD-10-CM code descriptions ZIP path.');

const entries = unzipSync(new Uint8Array(await readFile(archivePath)));
const orderFile = Object.entries(entries).find(([name]) => name.endsWith('/icd10cm-order-2027.txt'))?.[1];
if (!orderFile) throw new Error('CDC order file not found in ZIP.');

const official = new Map();
for (const line of strFromU8(orderFile).split(/\r?\n/)) {
  if (line.length < 76) continue;
  const rawCode = line.slice(6, 13).trim();
  const code = rawCode.length > 3 ? `${rawCode.slice(0, 3)}.${rawCode.slice(3)}` : rawCode;
  official.set(code, { short: line.slice(16, 76).trim(), validForSubmission: line[14] === '1' });
}

const schema = JSON.parse(await readFile(new URL('../public/forms/schema.json', import.meta.url), 'utf8'));
const codes = [...new Set(schema.choices['clinical.primary_diagnosis']
  .map((choice) => /^([A-TV-Z]\d{2}(?:\.[A-Z0-9]{1,4})?)\s+-/.exec(choice)?.[1])
  .filter(Boolean))].sort();
const missing = codes.filter((code) => !official.has(code));
if (missing.length) throw new Error(`Codes not in CDC FY2027 file: ${missing.join(', ')}`);

const descriptions = Object.fromEntries(codes.map((code) => [code, official.get(code).short]));
const output = {
  source: 'https://ftp.cdc.gov/pub/Health_Statistics/NCHS/Publications/ICD10CM/2027/icd10cm-code-descriptions-2027.zip',
  effective: '2026-10-01 through 2027-09-30',
  descriptions,
};
await writeFile(new URL('../public/forms/diagnosis_short_descriptions.json', import.meta.url), `${JSON.stringify(output, null, 2)}\n`);
console.log(`Wrote ${codes.length} official ICD-10-CM short descriptions.`);
