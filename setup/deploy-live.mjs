import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const mailOnly = process.env.ENQUIRY_DELIVERY === 'cloudflare';
const validators = {
  ...(mailOnly ? {} : {
    OPERATIONS_SCRIPT_URL: /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/,
    OPERATIONS_SHARED_SECRET: /^[a-f0-9]{64}$/
  }),
  TURNSTILE_SITE_KEY: /^[\w-]{12,128}$/,
  TURNSTILE_SECRET: /^[\w-]{12,128}$/
};

const missing = Object.entries(validators)
  .filter(([name, pattern]) => !pattern.test(process.env[name] || ''))
  .map(([name]) => name);
if (missing.length) {
  console.error('Live release configuration is incomplete. Check ' + missing.join(', '));
  process.exitCode = 1;
} else {
  const variables = Object.fromEntries(Object.keys(validators).map(name => [name, process.env[name]]));
  const environment = {...process.env};
  for (const name of Object.keys(validators)) delete environment[name];

  // Keep the credential file out of the public asset directory and the build logs.
  const directory = mkdtempSync(join(tmpdir(), 'mlh-deploy-'));
  const secretsFile = join(directory, 'secrets.json');
  try {
    writeFileSync(secretsFile, JSON.stringify(variables), {mode: 0o600, flag: 'wx'});
    const mode = mailOnly ? ['--var', 'ENQUIRY_DELIVERY:cloudflare'] : [];
    const result = spawnSync('npx', ['wrangler', 'deploy', '--name', 'mahalaxmiholidays-web',
      '--keep-vars', '--secrets-file', secretsFile, ...mode], {env: environment, stdio: 'inherit'});
    if (result.error) console.error('Unable to start Wrangler.');
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(secretsFile, {force: true});
    rmSync(directory, {recursive: true, force: true});
  }
}
