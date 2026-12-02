function canonicalTrackName(value) {
  const track = String(value || '').trim();
  const normalized = track.toLowerCase();

  if (/music|instrument/.test(normalized)) return 'Music';
  if (/vocational|mixed[\s_-]*media|regular/.test(normalized)) return 'Vocational';
  if (/academy|academic|mixed/.test(normalized)) return 'Academy';
  return track;
}

function trackCategory(value) {
  const track = canonicalTrackName(value).toLowerCase();
  if (track === 'music') return 'music';
  if (track === 'academy') return 'academy';
  if (track === 'vocational') return 'vocational';
  return 'unknown';
}

function canonicalAcademicYear(value, date = new Date()) {
  const year = String(value || '').trim();
  const range = year.match(/^(\d{4})\s*\/\s*(\d{4})$/);
  if (range) return `${range[1]}/${range[2]}`;

  const startYear = year.match(/^(\d{4})$/)?.[1];
  if (startYear) return `${startYear}/${Number(startYear) + 1}`;

  const currentYear = date.getFullYear();
  const start = date.getMonth() >= 7 ? currentYear : currentYear - 1;
  return `${start}/${start + 1}`;
}

module.exports = { canonicalTrackName, trackCategory, canonicalAcademicYear };