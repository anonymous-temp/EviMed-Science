/**
 * Delimited text into records, the one reader the deliverable checks share (W4-11, 2026-12-11).
 *
 * RFC 4180: a field may be wrapped in double quotes and then holds commas, doubled quotes ("") and line breaks as
 * text. Splitting on raw commas and raw newlines instead reads a quoted outcome 「完成基线, 入组」 as two columns and a
 * quoted line break as two rows — a false required finding on a table that parses.
 *
 * Total: it never throws; a quote left open runs to the end of the text, and a blank line is no record.
 * @module @evimed/domain/csvRecords
 */

/**
 * @param {unknown} source the CSV text; a leading byte-order mark is dropped
 * @param {string} [separator] one character, a comma by default
 * @returns {string[][]} one array of fields per non-blank record
 */
export function csvRecords(source, separator = ',') {
  const text = String(source ?? '').replace(/^\uFEFF/, '')
  /** @type {string[][]} */
  const records = []
  /** @type {string[]} */
  let record = []
  let field = ''
  let quoted = false
  let touched = false
  const endField = () => {
    record.push(field)
    field = ''
  }
  const endRecord = () => {
    endField()
    // A blank line is no record: one empty field and nothing else on it.
    if (touched || record.length > 1 || record[0] !== '') records.push(record)
    record = []
    touched = false
  }
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"'
          index += 1
        } else {
          quoted = false
        }
      } else {
        field += character
      }
    } else if (character === '"') {
      quoted = true
      touched = true
    } else if (character === separator) {
      endField()
      touched = true
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1
      endRecord()
    } else {
      field += character
    }
  }
  if (field !== '' || record.length || touched || quoted) endRecord()
  return records
}
