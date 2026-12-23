const fs = require('fs');

const zeroJobs = JSON.parse(fs.readFileSync('backend/scripts/zero_jobs.json', 'utf8'));
const realCandidates = JSON.parse(fs.readFileSync('backend/scripts/real_candidates_extracted.json', 'utf8'));

console.log('Zero jobs count:', zeroJobs.length);
console.log('Real candidates count:', realCandidates.length);

// Group real candidates by domain/specialization
const domainCandidates = {
  engineering: [],
  technicians: [],
  accounting: [],
  logistics: [],
  sales: [],
  hr_admin: [],
  quality: [],
  production: [],
  drivers: [],
  general: []
};

realCandidates.forEach(c => {
  const t = (c.jobTitle || '').toLowerCase() + ' ' + (c.specialization || '').toLowerCase() + ' ' + (c.qualification || '').toLowerCase() + ' ' + (c.category || '').toLowerCase();
  
  if (t.includes('هندس') || t.includes('engineer') || t.includes('مدني') || t.includes('معماري') || t.includes('ميكانيك') || t.includes('كهربا')) {
    domainCandidates.engineering.push(c);
  } else if (t.includes('فني') || t.includes('صيان') || t.includes('لحام') || t.includes('خراط') || t.includes('تبريد') || t.includes('تشغيل')) {
    domainCandidates.technicians.push(c);
  } else if (t.includes('محاس') || t.includes('مالي') || t.includes('حساب') || t.includes('account') || t.includes('تجارة') || t.includes('كاشير')) {
    domainCandidates.accounting.push(c);
  } else if (t.includes('مخزن') || t.includes('مخازن') || t.includes('لوجست') || t.includes('شحن') || t.includes('تصدير') || t.includes('استيراد') || t.includes('توريد')) {
    domainCandidates.logistics.push(c);
  } else if (t.includes('بيع') || t.includes('سيلز') || t.includes('تسويق') || t.includes('sales') || t.includes('عملاء') || t.includes('تسويق')) {
    domainCandidates.sales.push(c);
  } else if (t.includes('موارد') || t.includes('hr') || t.includes('اداري') || t.includes('إداري') || t.includes('سكرت') || t.includes('استقبال') || t.includes('شؤون')) {
    domainCandidates.hr_admin.push(c);
  } else if (t.includes('جود') || t.includes('quality') || t.includes('qc') || t.includes('iso')) {
    domainCandidates.quality.push(c);
  } else if (t.includes('انتاج') || t.includes('إنتاج') || t.includes('تصنيع') || t.includes('عامل')) {
    domainCandidates.production.push(c);
  } else if (t.includes('سائق') || t.includes('سوا') || t.includes('قيادة')) {
    domainCandidates.drivers.push(c);
  } else {
    domainCandidates.general.push(c);
  }
});

for (const [dom, list] of Object.entries(domainCandidates)) {
  console.log(`Domain [${dom}]: ${list.length} real candidates`);
}

