# FormFiller Web (local)

Browser-based version of the desktop intake and PDF generator. It loads the bundled blank forms, keeps patient entries in browser memory, and creates the Demographic, OAR Psychotherapy, and Timeliness PDFs locally. It does not upload patient data or call an AI service.

## Run

Use Node.js 22.12+ or 24+:

```powershell
cd web
npm install
npm run dev
```

Open the printed localhost URL. `npm run build` creates a static `dist/` directory; serve that directory over localhost HTTP rather than opening `index.html` with `file://`.

## Workflow

1. Enter the patient data or import `patient_input.json` / an intake ZIP.
2. In Provider, upload a PNG/JPEG signature or draw one with a mouse, pen, or finger. Optional supporting documents can be included in the intake ZIP; the browser does not OCR or interpret them.
3. Review highlighted mandatory fields and any red PDF-width counters.
4. Generate and download individual PDFs or the ZIP of all three forms.

Provider name/license, phone, fax, and group name are retained in this browser's local storage for next time. Patient data and the signature are not retained after the tab closes. Export intake before closing if you need to resume later; the signature is not included in that ZIP and must be drawn or uploaded again. A private/incognito window may not retain provider defaults.

The highlighted mandatory data fields come from the same `field_maps/required_fields.json` used by the desktop app. As in the desktop app, blank mandatory fields are reported but do not prevent PDF generation. Text that exceeds a measured PDF field width is never silently truncated; generation stops with a field-specific error.

The web app uses no backend, analytics, CDN, or third-party requests at runtime. That does not by itself establish HIPAA compliance; hosting and deployment choices require a separate privacy and security review.

The OAR prints the FY2027 CDC ICD-10-CM official short description for the selected primary diagnosis, with the code in its separate box. Its font size is measured and reduced as needed to fit the narrow description area, using two lines for long descriptions. The bundled descriptions apply to services from October 1, 2026 through September 30, 2027; update the catalog for later service dates using `node scripts/update-diagnosis-descriptions.mjs <CDC-code-descriptions-zip>`. A code/description match does not establish Optum coverage or medical necessity.

Green diagnosis choices correspond to categories listed in Optum San Diego's [March 2026 FFS handbook](https://optumsandiego.com/content/dam/san-diego/documents/ffsproviders/manuals/FFS%20Operations%20Handbook.pdf#page=40). This is an inferred category match, not an Optum code-level approval or a payment determination. The handbook's older Title 9 diagnosis-only language conflicts with [DHCS BHIN 26-002](https://www.dhcs.ca.gov/wp-content/uploads/2026/05/BHIN-26-002-Access-Criteria.pdf#page=8), which says a mental health diagnosis is not a prerequisite for access to covered SMHS. Eligibility, clinical appropriateness, service authorization, contract terms, and current DHCS guidance still govern reimbursement.

When a JSON intake contains an ICD code that conflicts with its selected diagnosis, the selected diagnosis controls the PDFs and the app reports the mismatch. It also reports imported explanation text paired with an unchecked Yes box, and blocks generation until that conflict is reviewed.

## Form assets

`public/forms/` contains only blank templates, static backgrounds, widget geometry, and mappings. They are versioned snapshots of the desktop project's forms. When a form changes, update the maps and backgrounds together and visually review all generated PDFs before deploying.
