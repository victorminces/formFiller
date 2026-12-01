export const optumHandbookUrl = 'https://optumsandiego.com/content/dam/san-diego/documents/ffsproviders/manuals/FFS%20Operations%20Handbook.pdf#page=40';

// The March 2026 handbook names categories, not individual ICD-10-CM codes.
// This is a guide-category match, never a coverage or payment decision.
const categories = {
  F20: 'Psychotic disorder', F22: 'Psychotic disorder', F23: 'Psychotic disorder',
  F25: 'Psychotic disorder', F28: 'Psychotic disorder', F29: 'Psychotic disorder',
  F31: 'Mood disorder', F32: 'Mood disorder', F33: 'Mood disorder',
  F34: 'Mood disorder', F39: 'Mood disorder',
  F40: 'Anxiety disorder', F41: 'Anxiety disorder', F42: 'Anxiety-related disorder',
  F43: 'Trauma or adjustment disorder',
  F44: 'Dissociative disorder', F45: 'Somatic symptom disorder',
  F50: 'Eating disorder', F60: 'Personality disorder', F63: 'Impulse-control disorder',
  F84: 'Autism or pervasive developmental disorder',
  F90: 'Attention-deficit disorder', F91: 'Disruptive behavior disorder',
};

export function optumHandbookCategory(code) {
  if (code === 'F60.2' || !/^[A-TV-Z]\d{2}(?:\.[A-Z0-9]{1,4})?$/.test(code || '')) return '';
  return categories[code.slice(0, 3)] || '';
}
