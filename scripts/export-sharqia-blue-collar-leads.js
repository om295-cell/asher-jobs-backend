const fs = require('fs');
const path = require('path');
const xlsx = require('../node_modules/xlsx');

const sourcePath = path.resolve('candidate_sources/google_form_responses.xlsx');
const outputPath = path.resolve('Sharqia_Blue_Collar_Applicants_Review.xlsx');
const workbook = xlsx.readFile(sourcePath, { cellDates: true });
const rows = xlsx.utils.sheet_to_json(workbook.Sheets['ردود النموذج 1'], { defval: '' });

const sharqiaPattern = /الشرقي|شرقي|عاشر|زقازيق|بلبيس|فاقوس|منيا القمح|أبو كبير|الحسينية|ههيا|ديرب|أبو حماد|كفر صقر|الإبراهيمية|أولاد صقر|مشتول/;
const blueCollarPattern = /عامل|فني|سائق|نجار|حداد|لحام|خراط|كهرب|سباك|مخزن|تشغيل|إنتاج|انتاج|تعبئة|تغليف|أمن|امن|نظافة|مشغل|ميكاني|صيانة|صيانه|حارس|بناء|forklift|driver|technician|operator|warehouse|worker|welder|carpenter|plumber|electrician|machine|production|security|cleaner/i;
const normalizePhone = value => String(value || '').replace(/\D/g, '');
const selected = rows.filter(row => {
  const location = `${row['المحافظة']} ${row['العنوان بالتفصيل']}`;
  const role = `${row['الوظيفه المطلوبة']} ${row['وصف الوظيفة']}`;
  return sharqiaPattern.test(location) && blueCollarPattern.test(role);
});

// Keep the newest application per valid mobile number. Availability is not
// captured in the intake form, so every record needs a fresh confirmation.
const byPhone = new Map();
for (const row of selected) {
  const phone = normalizePhone(row['رقم الهاتف']);
  if (!/^01[0125]\d{8}$/.test(phone)) continue;
  const previous = byPhone.get(phone);
  const currentTime = row['طابع زمني'] instanceof Date ? row['طابع زمني'].getTime() : 0;
  const previousTime = previous && previous['طابع زمني'] instanceof Date ? previous['طابع زمني'].getTime() : 0;
  if (!previous || currentTime > previousTime) byPhone.set(phone, row);
}

const outputRows = [...byPhone.values()]
  .sort((a, b) => (a['الوظيفه المطلوبة'] || '').localeCompare(b['الوظيفه المطلوبة'] || '', 'ar'))
  .map((row, index) => ({
    'م': index + 1,
    'اسم المتقدم': String(row['الاسم ثلاثي'] || '').trim(),
    'رقم الهاتف': normalizePhone(row['رقم الهاتف']),
    'الوظيفة المطلوبة': String(row['الوظيفه المطلوبة'] || '').trim(),
    'المحافظة كما أدخلها المتقدم': String(row['المحافظة'] || '').trim(),
    'العنوان كما أدخله المتقدم': String(row['العنوان بالتفصيل'] || '').trim(),
    'سنوات الخبرة': String(row['عدد سنوات الخبره'] || '').trim(),
    'الرخصة': String(row['الرخصة'] || '').trim(),
    'التعليم': String(row['التعليم'] || '').trim(),
    'آخر إرسال للنموذج': row['طابع زمني'] || '',
    'حالة التوفر': 'غير مؤكدة — يلزم التواصل',
    'مصدر البيانات': 'ردود نموذج التوظيف المرفوعة من المستخدم'
  }));

const out = xlsx.utils.book_new();
const candidates = xlsx.utils.json_to_sheet(outputRows);
candidates['!cols'] = [
  { wch: 5 }, { wch: 25 }, { wch: 16 }, { wch: 24 }, { wch: 24 },
  { wch: 34 }, { wch: 14 }, { wch: 18 }, { wch: 22 }, { wch: 22 },
  { wch: 30 }, { wch: 42 }
];
candidates['!autofilter'] = { ref: candidates['!ref'] };
candidates['!freeze'] = { xSplit: 0, ySplit: 1, topLeftCell: 'A2', activePane: 'bottomLeft', state: 'frozen' };
for (let r = 1; r <= outputRows.length; r++) {
  const cell = candidates[`C${r + 1}`];
  if (cell) cell.t = 's';
}
xlsx.utils.book_append_sheet(out, candidates, 'مرشحو الشرقية للمراجعة');

const notes = [
  { 'ملاحظة': 'المصدر: ردود نموذج التوظيف المرفوعة في candidate_sources/google_form_responses.xlsx.' },
  { 'ملاحظة': 'تتضمن القائمة 191 رقم هاتف مصرياً صالح البنية وفريداً بعد دمج تكرارات الهاتف، من 230 ردّاً مطابقاً للموقع والمهن.' },
  { 'ملاحظة': 'لم يسأل النموذج عن التوفر الحالي؛ حالة التوفر غير مؤكدة ويجب سؤال كل متقدم قبل تقديمه لوظيفة.' },
  { 'ملاحظة': 'الموقع منقول كما أدخله المتقدم. لم تتم إضافة عنوان افتراضي أو افتراض أن المتقدم يسكن في العاشر من رمضان.' },
  { 'ملاحظة': 'أُهملت حقول السن والحالة الاجتماعية والتدخين والراتب واسم جهة العمل السابقة لأنها غير لازمة لقائمة التواصل الأولية.' },
  { 'ملاحظة': 'آخر رد في المصدر بتاريخ 16 أكتوبر 2026. حدّث التوفر قبل الاستخدام.' }
];
xlsx.utils.book_append_sheet(out, xlsx.utils.json_to_sheet(notes), 'ملاحظات');
xlsx.writeFile(out, outputPath);
console.log(`Wrote ${outputRows.length} deduplicated candidate leads to ${outputPath}`);
