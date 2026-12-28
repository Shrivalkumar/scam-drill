// The last 10 finished reports, kept only in this browser. `storage` is window.localStorage in
// the app and a small fake in tests. Storage can be full or blocked, so nothing here throws.
const KEY = 'scam-drill-reports';
const LIMIT = 10;

export function loadReports(storage) {
  try {
    const list = JSON.parse(storage.getItem(KEY));
    return Array.isArray(list) ? list.filter((r) => r && typeof r === 'object').slice(0, LIMIT) : [];
  } catch {
    return [];
  }
}

export function saveReport(storage, report) {
  const list = [report, ...loadReports(storage)].slice(0, LIMIT); // newest first
  try {
    storage.setItem(KEY, JSON.stringify(list));
    return true;
  } catch {
    return false;
  }
}

export function deleteReports(storage) {
  try {
    storage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}
