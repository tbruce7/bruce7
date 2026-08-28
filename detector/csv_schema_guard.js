// Shared by detector.js and post_tier2_monitor.js. Prevents the header/row schema-mismatch bug
// that happened twice manually (detector's CSV, then the monitor's CSV): a file's on-disk header
// is fixed at creation, and adding a column later silently desyncs from it until someone notices
// and fixes it by hand. This runs the same fix automatically, at startup, before any row is
// appended for the day.

const fs = require('fs');

function parseCSVLine(line) {
  const fields = [];
  let field = '', inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') { if (line[i+1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { fields.push(field); field = ''; }
      else field += c;
    }
  }
  fields.push(field);
  return fields;
}

function parseCSV(text) {
  const rows = []; let row = [], field = '', inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') { if (text[i+1] === '"') { field += '"'; i++; } else inQuotes = false; }
      else field += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
      else if (c === '\r') {}
      else field += c;
    }
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function escapeCsv(v) {
  return '"' + String(v ?? '').replace(/"/g, '""') + '"';
}

// filePath: the day's CSV file to check. expectedHeader: array of column names, the single
// source of truth (defined once in the calling file, not re-derived from however rows happen
// to be constructed). logPrefix: e.g. '[detector]' or '[monitor]', for clear log lines.
function ensureCsvSchema(filePath, expectedHeader, logPrefix) {
  if (!fs.existsSync(filePath)) return; // nothing to normalize — file will be created with the correct header on first write

  let text;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch (e) {
    console.error(`${logPrefix} [schema-guard] could not read ${filePath} to check schema:`, e.message);
    return;
  }
  const firstNewline = text.indexOf('\n');
  const headerLine = firstNewline === -1 ? text : text.slice(0, firstNewline);
  const onDiskHeader = parseCSVLine(headerLine);

  if (JSON.stringify(onDiskHeader) === JSON.stringify(expectedHeader)) return; // already matches, nothing to do

  console.log(`${logPrefix} [schema-guard] header mismatch in ${filePath}: on-disk has ${onDiskHeader.length} cols, expected ${expectedHeader.length}. Normalizing...`);

  const backupPath = `${filePath}.bak.${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    fs.copyFileSync(filePath, backupPath);
  } catch (e) {
    console.error(`${logPrefix} [schema-guard] failed to back up ${filePath}, aborting normalization:`, e.message);
    return;
  }

  const all = parseCSV(text);
  const dataRows = all.slice(1);
  const oldIdx = {};
  onDiskHeader.forEach((h, i) => oldIdx[h] = i);

  const droppedCols = onDiskHeader.filter(h => !expectedHeader.includes(h));
  if (droppedCols.length) {
    console.log(`${logPrefix} [schema-guard] columns present on disk but not in the current schema (dropped): ${droppedCols.join(', ')}`);
  }

  const out = [expectedHeader.join(',')];
  for (const row of dataRows) {
    if (row.length === 1 && row[0] === '') continue; // trailing blank line
    const mapped = expectedHeader.map(col => {
      const i = oldIdx[col];
      return (i !== undefined && row[i] !== undefined) ? row[i] : '';
    });
    out.push(mapped.map(escapeCsv).join(','));
  }

  try {
    fs.writeFileSync(filePath, out.join('\n') + '\n');
    console.log(`${logPrefix} [schema-guard] normalized ${dataRows.length} rows in ${filePath} (backup: ${backupPath})`);
  } catch (e) {
    console.error(`${logPrefix} [schema-guard] failed to write normalized ${filePath}:`, e.message);
  }
}

module.exports = { ensureCsvSchema, parseCSV, parseCSVLine };
