const key='cargo-handoff-draft-v1';

export function readPending(storage) {
  try {
    const raw=JSON.parse(storage.getItem(key));
    if (!raw || !Array.isArray(raw.lines) || raw.lines.length>16) return null;
    const valid=raw.lines.every(line=>/^C\d{5}$/.test(line.barcode) &&
      ['load','receive','hold','release','return'].includes(line.action) && typeof line.reason==='string' &&
      (line.action==='return' ? typeof line.leg==='string' : line.leg===undefined));
    if (!valid || !Number.isInteger(raw.at) || raw.at<0 || raw.at>10080) return null;
    return {station:raw.station,at:raw.at,lines:raw.lines,pending:raw.pending ?? null};
  } catch {
    return null;
  }
}

export function savePending(storage,draft,pending) {
  try {
    if (draft.lines.length || pending) storage.setItem(key,JSON.stringify({...draft,pending}));
    else storage.removeItem(key);
  } catch {
    // The active workspace remains usable with a blocked storage area.
  }
}

export function localStore() {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}
