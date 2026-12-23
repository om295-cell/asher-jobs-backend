const fs = require('fs');

const zeroJobs = JSON.parse(fs.readFileSync('backend/scripts/zero_jobs.json', 'utf8'));
const realCandidates = JSON.parse(fs.readFileSync('backend/scripts/real_candidates_extracted.json', 'utf8'));

console.log('Vacant jobs:', zeroJobs.length);
console.log('Real candidates:', realCandidates.length);

// Check Sharqia residents
const sharqiaReal = realCandidates.filter(c => {
  const g = (c.gov || '').toLowerCase();
  const a = (c.address || '').toLowerCase();
  return g.includes('شرق') || g.includes('عاشر') || a.includes('شرق') || a.includes('عاشر') || a.includes('زقازيق') || a.includes('بلبيس') || a.includes('10th');
});

console.log('Real candidates strictly resident in Sharqia / 10th of Ramadan:', sharqiaReal.length);

// What job titles do the real candidates have?
console.log('\nSample job titles from real Sharqia candidates:');
sharqiaReal.slice(0, 25).forEach((c, i) => {
  console.log((i+1) + '. ' + c.name + ' | ' + c.jobTitle + ' | ' + c.phone + ' | ' + c.gov + ' | ' + c.address);
});

