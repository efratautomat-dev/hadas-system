// The Gmail labels invoices-ingest works with — ONE definition, shared with
// hadas-api (which marks a parked email "not relevant", 01.12.2026). A label
// spelled differently in two places is a label that silently does not match.
export const SOURCE_LABEL_NAME    = "מסמכים מספקים";
export const PROCESSED_LABEL_NAME = "טופל_ממתין במערכת";
export const FAILED_LABEL_NAME    = "פענוח נכשל";        // parks emails that keep failing extraction
