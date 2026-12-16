// Registration syntax only. A matching string does not establish that a
// registry issued the number or that the source describes that study.
export const studyRegistryShapes = Object.freeze({
  nct: { prefix: /^NCT/i, full: /^NCT\d{8}$/i, expected: "NCT followed by 8 digits" },
  isrctn: { prefix: /^ISRCTN/i, full: /^ISRCTN\d{8}$/i, expected: "ISRCTN followed by 8 digits" },
  chictr: { prefix: /^ChiCTR/i, full: /^ChiCTR(?:\d{10}|-[A-Z]{3}-\d{8})$/i, expected: "ChiCTR followed by 10 digits, or ChiCTR-XXX-######## for a legacy registration" },
  actrn: { prefix: /^ACTRN/i, full: /^ACTRN\d{14}$/i, expected: "ACTRN followed by 14 digits" },
  umin: { prefix: /^(?:JPRN-)?UMIN/i, full: /^(?:JPRN-)?UMIN\d{9}$/i, expected: "UMIN followed by 9 digits, optionally prefixed by JPRN-" },
  drks: { prefix: /^DRKS/i, full: /^DRKS\d{8}$/i, expected: "DRKS followed by 8 digits" },
  jrct: { prefix: /^(?:JPRN-)?jRCT/i, full: /^(?:JPRN-)?jRCT(?:\d{10}|[A-Z]\d{9})$/i, expected: "jRCT followed by 10 digits or a letter and 9 digits, optionally prefixed by JPRN-" },
  ctri: { prefix: /^CTRI/i, full: /^CTRI\/\d{4}\/\d{2}\/\d{6}$/i, expected: "CTRI/YYYY/MM/######" },
  prospero: { prefix: /^(?:PROSPERO|CRD)/i, full: /^(?:PROSPERO[\s:]+)?CRD420\d{8,9}$/i, expected: "CRD420 followed by 8 or 9 digits, optionally prefixed by PROSPERO" },
  eudract: { prefix: /^(?:EudraCT|EUCTR)/i, full: /^(?:EudraCT|EUCTR)[\s:]*\d{4}-\d{6}-\d{2}(?:-[A-Z]{2})?$/i, expected: "EudraCT or EUCTR followed by YYYY-######-##, optionally with a country code" },
  ctis: { prefix: /^(?:CTIS|EU CT)/i, full: /^(?:CTIS|EU CT)[\s:]*\d{4}-\d{6}-\d{2}-\d{2}$/i, expected: "CTIS or EU CT followed by YYYY-######-##-##" },
  euNumber: { prefix: /^\d{4}-\d{4,}-\d/, full: /^\d{4}-\d{6}-\d{2}(?:-\d{2})?$/, expected: "YYYY-######-## (EudraCT) or YYYY-######-##-## (CTIS)" },
});
