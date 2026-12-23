const https = require('https');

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
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(body) }));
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
      headers: { 'Authorization': 'Bearer ' + token }
    }, res => {
      let body = '';
      res.on('data', d => body += d);
      res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end();
  });
}

function deleteReq(url, token) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname,
      port: 443,
      path: u.pathname,
      method: 'DELETE',
      headers: { 'Authorization': 'Bearer ' + token }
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

async function run() {
  console.log('Logging in as admin...');
  const login = await postJSON('https://asher-jobs-backend.vercel.app/api/auth/login', {
    credential: 'admin@asherjobs.com',
    password: 'Admin@123456'
  });
  const token = login.data?.data?.token;
  if (!token) {
    console.error('Failed to log in:', login);
    return;
  }
  console.log('Logged in successfully.');

  console.log('Fetching all jobs from production...');
  const res = await getJSON('https://asher-jobs-backend.vercel.app/api/admin/jobs', token);
  const jobs = res.data?.data?.jobs || res.data?.data || [];
  console.log('Total jobs in database:', jobs.length);

  // Match garbage titles
  const garbageJobs = jobs.filter(j => {
    const n = ((j.name || '') + ' ' + (j.nameAr || '')).toLowerCase();
    return n.includes('the current local time') ||
           n.includes('the user\'s current state') ||
           n.includes('the user’s current state') ||
           n.includes('active document') ||
           n.includes('cursor is on line') ||
           n.includes('other open documents') ||
           n.includes('language_') ||
           n.includes('asher jobs db') ||
           n.includes('.env') ||
           n.includes('upload.middleware') ||
           n.includes('vercel.json') ||
           n.includes('jobtitlereview') ||
           n.includes('jobcategory');
  });

  console.log(`Found ${garbageJobs.length} garbage job titles to delete:`);
  garbageJobs.forEach((g, i) => {
    console.log(`${i + 1}. [ID: ${g._id}] "${g.nameAr}" | "${g.name}"`);
  });

  if (garbageJobs.length === 0) {
    console.log('No garbage jobs found.');
    return;
  }

  console.log('\nProceeding to delete them via DELETE /api/admin/jobs/:id...');
  let deletedCount = 0;
  for (const g of garbageJobs) {
    const delRes = await deleteReq(`https://asher-jobs-backend.vercel.app/api/admin/jobs/${g._id}`, token);
    if (delRes.status === 200 || delRes.data?.success) {
      console.log(`✓ Deleted [${g._id}]: "${g.nameAr}"`);
      deletedCount++;
    } else {
      console.error(`✗ Failed to delete [${g._id}]:`, delRes);
    }
  }

  console.log(`\nSuccessfully deleted ${deletedCount} of ${garbageJobs.length} garbage job titles.`);

  // Verify updated list
  const verifyRes = await getJSON('https://asher-jobs-backend.vercel.app/api/admin/jobs', token);
  const remaining = verifyRes.data?.data?.jobs || verifyRes.data?.data || [];
  console.log('Updated total jobs in database:', remaining.length);
}

run().catch(console.error);

