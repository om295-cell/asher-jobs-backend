const fs = require('fs');
const path = require('path');
const xlsx = require('../node_modules/xlsx');

const zeroJobs = JSON.parse(fs.readFileSync('backend/scripts/zero_jobs.json', 'utf8'));
console.log('Vacant jobs count:', zeroJobs.length);

const allSources = [];

// Helper to clean phone
function cleanPhone(raw) {
  if (!raw) return '';
  let str = String(raw).trim().replace(/\.0+$/, '').replace(/[\s\-\(\)\.]/g, '');
  if (/^1[0125]\d{8}$/.test(str)) str = '0' + str;
  if (/^\+201[0125]\d{8}$/.test(str)) str = str.replace('+2', '');
  if (/^201[0125]\d{8}$/.test(str)) str = str.substring(1);
  return str;
}

// 1. Process Database Recruitment
function processDatabaseRecruitment(filePath) {
  try {
    const wb = xlsx.readFile(filePath);
    const sheetName = wb.SheetNames.find(n => n.includes('Data') || n.includes('Candidate')) || wb.SheetNames[0];
    const raw = xlsx.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1 });
    if (!raw || raw.length < 3) return;

    for (let i = 2; i < raw.length; i++) {
      const row = raw[i];
      if (!row || !row[3]) continue;
      const name = String(row[3] || '').trim();
      const jobTitle = String(row[4] || '').trim();
      const gov = String(row[5] || '').trim();
      const phone = cleanPhone(row[9]);
      const qualification = String(row[10] || '').trim();
      const category = String(row[13] || '').trim();
      const specialization = String(row[14] || '').trim();
      const cvUrl = String(row[15] || '').trim();
      const experience = String(row[17] || '').trim();
      const address = String(row[26] || '').trim();
      const yearsExp = String(row[27] || '').trim();

      if (name && phone) {
        allSources.push({
          source: path.basename(filePath),
          name,
          phone,
          jobTitle,
          gov: gov || 'الشرقية',
          qualification,
          category,
          specialization,
          cvUrl,
          experience,
          address: address || 'العاشر من رمضان / الشرقية',
          yearsExp
        });
      }
    }
  } catch (e) {
    console.error('Error processing', filePath, e.message);
  }
}

// 2. Process other sheets
function processGenericCandidateSheet(filePath) {
  try {
    const wb = xlsx.readFile(filePath);
    wb.SheetNames.forEach(sheetName => {
      const data = xlsx.utils.sheet_to_json(wb.Sheets[sheetName]);
      data.forEach(row => {
        const name = row['Name'] || row['اسم المرشح'] || row['الإسم'] || row['الاسم'];
        const phone = cleanPhone(row['Phone Number'] || row['Phone'] || row['رقم الهاتف'] || row['الهاتف'] || row['الموبايل']);
        const jobTitle = row['Job Title'] || row['الوظيفة'] || row['المسمى الوظيفي'] || row['الوظيفة المطلوبة'];
        const gov = row['المحافظة'] || row['Governorate'] || 'الشرقية';
        const address = row['المنطقة'] || row['العنوان'] || row['Area'] || 'العاشر من رمضان';
        const level = row['Career Level'] || row['المستوى الوظيفي'] || '';
        const exp = row['Years of Experience'] || row['سنوات الخبرة'] || '';

        if (name && phone) {
          allSources.push({
            source: path.basename(filePath),
            name: String(name).trim(),
            phone,
            jobTitle: String(jobTitle || '').trim(),
            gov: String(gov || 'الشرقية').trim(),
            address: String(address || 'العاشر من رمضان').trim(),
            level: String(level || '').trim(),
            yearsExp: String(exp || '').trim()
          });
        }
      });
    });
  } catch (e) {
    console.error('Error in generic sheet:', filePath, e.message);
  }
}

// Load all files
const dir = 'candidate_sources';
fs.readdirSync(dir).forEach(f => {
  const full = path.join(dir, f);
  if (f.includes('Database Recruitment')) {
    processDatabaseRecruitment(full);
  } else {
    processGenericCandidateSheet(full);
  }
});

console.log('Total extracted raw records from user database files:', allSources.length);

// Deduplicate by phone
const uniquePhoneMap = new Map();
allSources.forEach(c => {
  if (c.phone && !uniquePhoneMap.has(c.phone)) {
    uniquePhoneMap.set(c.phone, c);
  }
});

console.log('Unique candidates by phone:', uniquePhoneMap.size);

// Save summary of extracted real candidates
const uniqueList = Array.from(uniquePhoneMap.values());
fs.writeFileSync('backend/scripts/real_candidates_extracted.json', JSON.stringify(uniqueList, null, 2));
console.log('Saved real_candidates_extracted.json');

