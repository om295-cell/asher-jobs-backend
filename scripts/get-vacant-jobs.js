const https = require('https');
const fs = require('fs');

function postJSON(url, data) {
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify(data);
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });
    req.on('error', reject);
    req.write(postData);
    req.end();
  });
}

function getJSON(url, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname + (u.search || ''),
      method: 'GET',
      headers: {
        'Authorization': 'Bearer ' + token
      }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch (e) {
          resolve({ status: res.statusCode, body });
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  console.log('Logging in to production backend...');
  const loginRes = await postJSON('https://asher-jobs-backend.vercel.app/api/auth/login', {
    credential: 'admin@asherjobs.com',
    password: 'Admin@123456'
  });

  if (!loginRes.data?.data?.token) {
    console.error('Login failed:', loginRes);
    return;
  }

  const token = loginRes.data.data.token;
  console.log('Logged in successfully. Fetching jobs...');

  const jobsRes = await getJSON('https://asher-jobs-backend.vercel.app/api/admin/jobs', token);
  const raw = jobsRes.data?.data;
  const jobs = Array.isArray(raw) ? raw : (raw?.jobs || []);
  const summary = raw?.summary || {};

  console.log('Summary:', summary);
  console.log('Total jobs returned:', jobs.length);

  const zeroJobs = jobs.filter(j => (j.candidateCount || 0) === 0);
  console.log('Jobs with 0 candidates:', zeroJobs.length);

  const less10Jobs = jobs.filter(j => (j.candidateCount || 0) < 10);
  console.log('Jobs with < 10 candidates:', less10Jobs.length);

  // Save the zeroJobs and less10Jobs to a JSON file for analysis
  fs.writeFileSync('backend/scripts/zero_jobs.json', JSON.stringify(zeroJobs, null, 2));
  console.log('Saved zero_jobs.json');

  console.log('\nSample zero candidate positions:');
  zeroJobs.slice(0, 30).forEach((j, i) => {
    console.log(`${i + 1}. [${j.categoryId?.nameAr || 'عام'}] ${j.nameAr} (${j.name})`);
  });
}

main().catch(console.error);

