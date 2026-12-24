// Ships the code to both web app deployments, so their URLs never change:
//  - MAIN: the help desk (access: anyone at beth-tikvah.org, signed in)
//  - PUBLIC: ticket links in requester emails (access: anyone, no sign-in)
// Web app access comes from the manifest of each version, so the public version is built from a copy
// of the manifest with access ANYONE_ANONYMOUS, then the normal manifest is put back.
// Usage: node scripts/deploy.mjs "description"   (needs `clasp login` as helpdesk@)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const MAIN = 'AKfycbxq1dQsHIebA-aOH3n7RMwsmSrRYtEbV-uzyWMVQafKBaep_d7Uau2PFbye_7qLedM';
const code = fs.readFileSync(new URL('../src/Code.js', import.meta.url), 'utf8');
const PUBLIC = process.env.PUBLIC_DEPLOYMENT_ID || (code.match(/PUBLIC_WEB_APP_URL = '[^']*\/s\/([^/]+)\/exec'/) || [])[1] || '';
const desc = process.argv[2] || 'Update';
const manifestPath = new URL('../src/appsscript.json', import.meta.url);
const original = fs.readFileSync(manifestPath, 'utf8');
const clasp = (...args) => console.log(execFileSync('clasp', args, { encoding: 'utf8' }).trim().split('\n').pop());

try {
  clasp('push', '--force');
  clasp('create-deployment', '--deploymentId', MAIN, '--description', desc);
  const m = JSON.parse(original);
  m.webapp.access = 'ANYONE_ANONYMOUS';
  fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
  clasp('push', '--force');
  if (PUBLIC) clasp('create-deployment', '--deploymentId', PUBLIC, '--description', 'Ticket links: ' + desc);
  else clasp('create-deployment', '--description', 'Ticket links (public)');
} finally {
  fs.writeFileSync(manifestPath, original);
  clasp('push', '--force');
}
