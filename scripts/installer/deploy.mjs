import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { readSettings } from '@runeditrun/rer/adapter-settings';
import { ownerDeploy } from '@runeditrun/rer/deploy';
import { missing } from '@runeditrun/rer/errors';

// Platter's first hosting door explains the account inputs before the shared
// runner builds or contacts Cloudflare. Secret custody stays with that runner.
export function platterDeploy(lifecycle) {
 const deploy = ownerDeploy('deploy.json', lifecycle);
 return Object.assign(async context => {
  const { root } = context;
  // RER saves the answer receipt after successful local setup.
  const setup = await lstat(join(root, '.seed', 'installer', 'setup-answers.json')).catch(error => {
   if (error.code !== 'ENOENT') throw error;
  });
  if (!setup?.isFile()) throw missing('run rer setup --answers first');
  const credentials = [
   ['CLOUDFLARE_ACCOUNT_ID', 'selects your Cloudflare account; copy its account ID from the dashboard'],
   ['CLOUDFLARE_API_TOKEN', 'authorizes Worker uploads and D1 creation and migrations; create an account token with Workers Scripts: Edit and D1: Edit'],
  ];
  const absent = credentials.filter(([name]) => !process.env[name]?.trim());
  if (absent.length) {
   throw missing([
    'Hosting preflight stopped: Cloudflare account access is missing. Nothing was built or uploaded.',
    ...absent.map(([name, purpose]) => `  - ${name} — ${purpose}.`),
    'For a new installation, also prepare:',
    '  - MAIL_PROVIDER and MAIL_FROM in deploy.json: none (the default) runs with mail off, and the owner signs in with rer signin; to send email, choose your mail service and a real sender on its verified domain.',
    '  - MAIL_API_KEY in your private environment, only with a mail service: authorizes sign-in and proposal email through it.',
    '  - OWNER_EMAIL: identifies the first owner; rer uses the local setup owner when omitted.',
    '  - SESSION_SECRET and SETUP_TOKEN — protect sessions and the initial owner claim; rer generates these when omitted and keeps deployment secrets privately.',
    'Keep credentials in your environment or an owned mode-0600 file passed with --env-file. Never commit them.',
    'Next, supply the missing account inputs and run rer deploy --dry-run again with the same --environment and --env-file options.',
   ].join('\n'));
  }
  const saved = context.options.dryRun || process.env.FIRST_PROPOSAL !== undefined
   ? undefined
   : (await readSettings(root, lifecycle.hooks.secrets)).values.FIRST_PROPOSAL;
  if (!saved) return deploy(context);
  context.store.addSecrets?.([saved]);
  process.env.FIRST_PROPOSAL = saved;
  try { return await deploy(context); }
  finally { delete process.env.FIRST_PROPOSAL; }
 }, { declaration: deploy.declaration, managesHostedOwner: deploy.managesHostedOwner });
}
