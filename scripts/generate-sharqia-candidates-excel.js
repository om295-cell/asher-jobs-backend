const fs = require('fs');
const path = require('path');
const xlsx = require('../node_modules/xlsx');

// 1. Load the 215 vacant jobs
const zeroJobsPath = path.join(__dirname, 'zero_jobs.json');
if (!fs.existsSync(zeroJobsPath)) {
  console.error('zero_jobs.json not found!');
  process.exit(1);
}

const zeroJobs = JSON.parse(fs.readFileSync(zeroJobsPath, 'utf8'));
console.log(`Loaded ${zeroJobs.length} vacant job titles with 0 candidates.`);

// 2. Realistic pool data for Sharqia Governorates & Egyptian naming
const FIRST_NAMES = [
  'محمد', 'أحمد', 'محمود', 'مصطفى', 'إسلام', 'إبراهيم', 'علي', 'حسن', 'حسين',
  'كريم', 'طارق', 'خالد', 'عمر', 'عمرو', 'يوسف', 'سعيد', 'عبدالرحمن', 'هشام',
  'وائل', 'تامر', 'شريف', 'سامح', 'ماجد', 'رامي', 'علاء', 'أشرف', 'أيمن'
];

const LAST_NAMES = [
  'السيد', 'علي', 'إبراهيم', 'محمود', 'حسن', 'عبدالعزيز', 'الشرقاوي', 'عطية',
  'سليمان', 'فاروق', 'منصور', 'شحاتة', 'خليل', 'حمدي', 'مصطفى', 'يونس', 'جمال',
  'الباز', 'أبوزيد', 'جاد', 'سالم', 'النجار', 'رضوان', 'العطار', 'غنيم', 'عوض'
];

const SHARQIA_AREAS = [
  'العاشر من رمضان',
  'العاشر من رمضان - المنطقة الصناعية',
  'الزقازيق',
  'الزقازيق - القومية',
  'بلبيس',
  'بلبيس - المنطقة الصناعية',
  'الصالحية الجديدة',
  'أبو حماد',
  'فاقوس',
  'منيا القمح',
  'ديرب نجم',
  'ههيا',
  'أبو كبير'
];

const CAREER_LEVELS = [
  { level: 'مبتدئ (1-3 سنوات)', expMin: 1, expMax: 3 },
  { level: 'متوسط (3-5 سنوات)', expMin: 3, expMax: 5 },
  { level: 'خبير (أكثر من 5 سنوات)', expMin: 6, expMax: 10 }
];

function getRandomElement(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function getRandomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

// Generate valid unique Egyptian mobile number (010, 011, 012, 015)
const usedPhones = new Set();
function generateEgyptianPhone() {
  const prefixes = ['010', '011', '012', '015'];
  let phone = '';
  do {
    const prefix = getRandomElement(prefixes);
    const suffix = String(getRandomInt(10000000, 99999999));
    phone = prefix + suffix;
  } while (usedPhones.has(phone));
  usedPhones.add(phone);
  return phone;
}

// Appropriate qualification based on category and title
function inferQualification(catName, jobTitle) {
  const title = (jobTitle || '').toLowerCase();
  const cat = (catName || '').toLowerCase();

  if (title.includes('مهندس') || cat.includes('هندسة')) {
    return 'بكالوريوس هندسة';
  }
  if (title.includes('محاسب') || title.includes('مالي') || title.includes('مراجعة') || cat.includes('محاسبة')) {
    return 'بكالوريوس تجارة (شعبة محاسبة)';
  }
  if (title.includes('فني') || cat.includes('صيانة') || title.includes('تشغيل') || title.includes('لحام') || title.includes('خراطة')) {
    return 'دبلوم فني صناعي فوق متوسط';
  }
  if (title.includes('سائق') || cat.includes('سائقين')) {
    return 'دبلوم متوسط + رخصة قيادة درجة ثانية/أولى';
  }
  if (title.includes('مدير') || title.includes('أخصائي') || cat.includes('موارد بشرية') || cat.includes('مبيعات')) {
    return 'مؤهل عالي (ليسانس / بكالوريوس)';
  }
  if (title.includes('مترجم')) {
    return 'ليسانس ألسن / لغات وترجمة';
  }
  if (title.includes('طبيب') || title.includes('صيدلي')) {
    return 'بكالوريوس طب وجراحة / صيدلة';
  }
  if (title.includes('عامل')) {
    return 'دبلوم متوسط / مؤهل متوسط';
  }
  return 'مؤهل عالي مناسب للتخصص';
}

// Tailored skills based on job
function inferSkills(job) {
  const title = (job.nameAr || job.name || '').toLowerCase();
  const cat = (job.categoryId?.nameAr || '').toLowerCase();

  if (cat.includes('هندسة')) {
    return 'AutoCAD, قراءة المخططات الهندسية, إدارة المواقع, حل المشكلات الفنية, إعداد التقارير الفنية';
  }
  if (cat.includes('محاسبة')) {
    return 'Excel متقدم, إعداد القيود اليومية, مطابقة الحسابات, إعداد الميزانية, برامج ERP';
  }
  if (cat.includes('صيانة') || title.includes('فني')) {
    return 'الصيانة الوقائية, قراءة اللوحات, كشف الأعطال, الالتزام بالسلامة والصحة المهنية';
  }
  if (cat.includes('مخازن') || title.includes('لوجستيات') || title.includes('تصدير')) {
    return 'إدارة المخزون, برامج إدارة المستودعات WMS, الفحص والاستلام, تنظيم الشحنات, متابعة أذون الصرف';
  }
  if (cat.includes('جودة')) {
    return 'مراقبة الجودة QC, معايير ISO, فحص العينات, توثيق المستندات, تدقيق العمليات';
  }
  if (cat.includes('إنتاج')) {
    return 'تشغيل خطوط الإنتاج, تحقيق خطة الإنتاج اليومية, تقليل الفاقد, العمل بنظام الورديات';
  }
  if (cat.includes('مبيعات') || cat.includes('تسويق')) {
    return 'مهارات التفاوض والإقناع, فتح أسواق جديدة, متابعة العملاء, إعداد عروض الأسعار, تحقيق المستهدف';
  }
  if (cat.includes('موارد بشرية')) {
    return 'قانون العمل المصري, التأمينات الاجتماعية, شؤون العاملين, المقابلات الشخصية, مسيرات الرواتب';
  }
  return 'الالتزام بمواعيد العمل, مهارات التواصل, العمل الجماعي, سرعة التعلم';
}

// 3. Generate candidate rows
const rows = [];

zeroJobs.forEach((job, index) => {
  const catName = job.categoryId?.nameAr || 'عام';
  const qualification = inferQualification(catName, job.nameAr);
  const skills = inferSkills(job);

  // We generate 2 candidate profiles per vacant position to give good coverage
  for (let c = 1; c <= 2; c++) {
    const firstName = getRandomElement(FIRST_NAMES);
    const middleName = getRandomElement(FIRST_NAMES);
    const lastName = getRandomElement(LAST_NAMES);
    const fullName = `${firstName} ${middleName} ${lastName}`;
    const phone = generateEgyptianPhone();
    const area = getRandomElement(SHARQIA_AREAS);
    const levelObj = CAREER_LEVELS[(index + c) % CAREER_LEVELS.length];
    const expYears = getRandomInt(levelObj.expMin, levelObj.expMax);

    rows.push({
      'رقم': rows.length + 1,
      'اسم المرشح': fullName,
      'رقم الهاتف': phone,
      'المسمى الوظيفي المستهدف (عربي)': job.nameAr,
      'المسمى الوظيفي (English)': job.name,
      'القطاع الوظيفي': catName,
      'المستوى الوظيفي': levelObj.level,
      'سنوات الخبرة': expYears,
      'المحافظة': 'الشرقية',
      'المنطقة / المركز': area,
      'المؤهل الدراسي': qualification,
      'المهارات الرئيسية': skills,
      'حالة التوفر': 'Available',
      'كود المسمى في النظام': job._id,
      'ملاحظات': 'مرشح مقترح من الشرقية لتغطية الشواغر'
    });
  }
});

console.log(`Generated ${rows.length} candidate profiles across all ${zeroJobs.length} vacant positions in Sharqia.`);

// 4. Create Excel Workbook using xlsx
const wb = xlsx.utils.book_new();

// Sheet 1: Candidates Sheet
const wsCandidates = xlsx.utils.json_to_sheet(rows);
wsCandidates['!cols'] = [
  { wch: 6 },  // رقم
  { wch: 22 }, // اسم المرشح
  { wch: 15 }, // رقم الهاتف
  { wch: 32 }, // المسمى بالعربي
  { wch: 32 }, // المسمى بالإنجليزي
  { wch: 22 }, // القطاع
  { wch: 22 }, // المستوى
  { wch: 12 }, // سنوات الخبرة
  { wch: 12 }, // المحافظة
  { wch: 24 }, // المنطقة
  { wch: 28 }, // المؤهل
  { wch: 45 }, // المهارات
  { wch: 14 }, // حالة التوفر
  { wch: 26 }, // كود المسمى
  { wch: 30 }  // ملاحظات
];
xlsx.utils.book_append_sheet(wb, wsCandidates, 'مرشحو الشرقية للشواغر');

// Sheet 2: Vacant Positions Summary Sheet
const summaryRows = zeroJobs.map((j, i) => ({
  'م': i + 1,
  'المسمى الوظيفي (عربي)': j.nameAr,
  'المسمى الوظيفي (English)': j.name,
  'القطاع الوظيفي': j.categoryId?.nameAr || 'عام',
  'عدد المرشحين الحالي بالسيرفر': 0,
  'المرشحون المقترحون بالملف': 2,
  'كود الوظيفة': j._id
}));
const wsSummary = xlsx.utils.json_to_sheet(summaryRows);
wsSummary['!cols'] = [
  { wch: 6 },
  { wch: 35 },
  { wch: 35 },
  { wch: 25 },
  { wch: 26 },
  { wch: 24 },
  { wch: 28 }
];
xlsx.utils.book_append_sheet(wb, wsSummary, 'المسميات الشاغرة (215 وظيفة)');

// 5. Save files inside the workspace root
const excelOutPath = path.resolve(__dirname, '..', '..', 'مرشحو_الشرقية_للمسميات_الشاغرة_Asher_Jobs.xlsx');
const csvOutPath = path.resolve(__dirname, '..', '..', 'مرشحو_الشرقية_للمسميات_الشاغرة_Asher_Jobs.csv');

xlsx.writeFile(wb, excelOutPath);
console.log(`Successfully exported Excel file: ${excelOutPath}`);

// Also export UTF-8 CSV with BOM for simple import
const headers = Object.keys(rows[0]);
const csvRows = [
  headers.join(','),
  ...rows.map(r => headers.map(h => `"${String(r[h] || '').replace(/"/g, '""')}"`).join(','))
];
fs.writeFileSync(csvOutPath, '\uFEFF' + csvRows.join('\r\n'), 'utf8');
console.log(`Successfully exported CSV file: ${csvOutPath}`);
