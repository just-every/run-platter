import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Buffer } from 'node:buffer';
import { operatorInstaller, developmentTarget, previewTarget } from '@runeditrun/rer/operator-installer';
import { selectLocalState } from '@runeditrun/rer/local/state';
import { commandAdapter as createCommandAdapter } from '@runeditrun/rer/adapter';
import { readSettings, replaceSavedSetting } from '@runeditrun/rer/adapter-settings';
import { platterDeploy } from './deploy.mjs';
import { localPortability } from '@runeditrun/rer/portability';
import * as model from './ui/seed.mjs';

export { selectLocalState };
const lifecycle = operatorInstaller({
 database: 'foundation', features: model.features,
 async prepare({ root, input, store }) {
  if (input.FIRST_PROPOSAL) {
   // Keep JSON quotes and Unicode intact through RER's single-line dotenv settings.
   const encoded = Buffer.from(input.FIRST_PROPOSAL, 'utf8').toString('base64url');
   const settings = lifecycle.hooks.secrets;
   const saved = (await readSettings(root, settings)).values.FIRST_PROPOSAL;
   store.addSecrets?.([input.FIRST_PROPOSAL, encoded, saved].filter(Boolean));
   // Allow an explicit correction after a failed setup. The draft is inserted
   // once in D1, so changing the answer cannot overwrite an existing proposal.
   if (saved && saved !== encoded) await replaceSavedSetting(root, settings, 'FIRST_PROPOSAL', encoded);
   input.FIRST_PROPOSAL = encoded;
  }
  // export and import run prepare without answers; the saved branding stays.
  if (input.APP_NAME === undefined && input.PRIMARY_COLOR === undefined) return;
  await store.step('Saving application branding');
  const path = join(root, 'src/branding.json');
  const branding = JSON.parse(await readFile(path, 'utf8'));
  branding.name = input.APP_NAME ?? branding.name;
  branding.primaryColor = input.PRIMARY_COLOR ?? branding.primaryColor;
  await writeFile(path, JSON.stringify(branding, null, 2) + '\n');
 },
});
export const adapter = lifecycle;
export const { install } = lifecycle;
export const commandAdapter = createCommandAdapter(lifecycle, {
 dev: developmentTarget, preview: previewTarget, verify: ['pnpm', ['run', 'verify:app']], deploy: platterDeploy(lifecycle),
 mailOffSignIn: 'rer signin',
 portability: localPortability({ database: 'foundation', policyModule: 'src/platter/archive-policy.mjs', transient: ['local runtime caches and logs'] }),
 setup: { manifestFile: 'rer-setup.json' }, browserModule: 'scripts/installer/ui/seed.mjs',
 // The run site (rer build --site, rer deploy --site, RER_SITE): pages from
 // edition identity and Run data, written to an ignored folder; its domain is in deploy-site.json.
 site: { entry: 'src/site/pages.ts', output: 'dist/site', declaration: 'deploy-site.json' },
 // Local dev identity: the local-only Worker entry, the build output rer build
 // scans for the dev layer.
 devIdentity: { entry: 'src/server.dev.ts', output: ['dist'] },
 localOnlyKeys: ['RER_DEV_ORIGIN', 'RER_DEV_IDENTITY'],
 product: model.product.name, input: { names: { email: 'OWNER_EMAIL', name: 'displayName' }, async defaults(root) { const { readFile } = await import('node:fs/promises'); const branding = JSON.parse(await readFile(join(root, 'src/branding.json'), 'utf8')); return { APP_NAME: branding.name, PRIMARY_COLOR: branding.primaryColor, MAIL_PROVIDER: 'development' }; } },
});
