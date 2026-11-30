import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

test('Fly app configs keep each deployment paired with its own region and data volume', () => {
  const amsterdam = read('../fly.toml');
  const london = read('../fly.crm-qe-tower.toml');

  assert.match(amsterdam, /^app = 'qe-oc'$/m);
  assert.match(amsterdam, /^primary_region = 'ams'$/m);
  assert.match(amsterdam, /^  source = 'crm_data_ams'$/m);
  assert.match(london, /^app = 'crm-qe-tower'$/m);
  assert.match(london, /^primary_region = 'lhr'$/m);
  assert.match(london, /^  source = 'crm_data'$/m);
  assert.doesNotMatch(london, /crm_data_ams/);
  assert.doesNotMatch(amsterdam, /source = 'crm_data'/);
});

test('push deployment has independent jobs, configs, and tokens for both Fly apps', () => {
  const workflow = read('../.github/workflows/fly-deploy.yml');

  assert.match(workflow, /deploy-qe-oc:[\s\S]*?concurrency: deploy-qe-oc[\s\S]*?--config fly\.toml[\s\S]*?secrets\.FLY_QE_OC_TOKEN/);
  assert.match(workflow, /deploy-crm-qe-tower:[\s\S]*?concurrency: deploy-crm-qe-tower[\s\S]*?--config fly\.crm-qe-tower\.toml[\s\S]*?secrets\.FLY_API_TOKEN/);
  assert.match(workflow, /branches:\s*\n\s+- main/);
});
