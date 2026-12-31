// Use the same validator as the selected DSH CLI. No repository checkout or network access.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {checkHostCompatibility} from '../src/sdk.js';
const req=createRequire(resolve(process.argv[2]??'../gih-test-cli','package.json'));
const {parseMarketIndex,marketInstallTarget}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-plugin-market-index')));
const pkg=JSON.parse(readFileSync('package.json','utf8'));
const cliVersion=req('@deepseek-ai/dsh-plugin-market-index/package.json').version;
assert.ok(['0.3.0-rc.5','0.4.0-rc.2'].includes(cliVersion),'Unexpected DSH version: '+cliVersion);
assert.equal(checkHostCompatibility(pkg,cliVersion).compatible,true);
let evalCompat;
try {
  ({evaluatePluginCompatibility:evalCompat}=await import(pathToFileURL(req.resolve('@deepseek-ai/dsh-app-boot'))));
} catch {}
const url='https://raw.githubusercontent.com/julianbarthel6246-ux/dsh-gih-plugins/main/market/index.json';
const raw=JSON.parse(readFileSync('market/index.json','utf8'));
for (const [label,text] of [
  ['title',raw.title],
  ['description',raw.description],
  ['categories.tools.title',raw.metadata?.categories?.tools?.title],
  ['plugins[0].title',raw.plugins?.[0]?.title],
  ['plugins[0].description',raw.plugins?.[0]?.description],
]) {
  assert.equal(typeof text?.en,'string',label+' must include en');
  assert.ok(typeof text?.zh==='string'&&text.zh.trim(),label+' must include non-empty zh (DSH built-in locale id)');
  assert.equal(Object.hasOwn(text??{},'zh-cn'),false,label+' must not use zh-cn');
}
const index=parseMarketIndex(raw,url);
assert.equal(index.plugins.length,1);
const [plugin]=index.plugins;
assert.equal(plugin.name,pkg.name);
assert.equal(plugin.versions.length,1);
const [v]=plugin.versions;
assert.equal(v.version,pkg.version);
assert.equal(v.engines.dsh,pkg.engines.dsh);
if (evalCompat) {
  assert.equal(evalCompat({name:pkg.name,version:v.version,engines:v.engines},{},cliVersion),undefined);
  assert.equal(evalCompat(pkg,{},cliVersion),undefined);
}
assert.equal(v.source.type,'git');
assert.equal(v.source.path,undefined);
const {spec}=marketInstallTarget(plugin.name,v);
assert.equal(spec,pkg.repository.url+'#'+v.source.commit);
console.log(JSON.stringify({format:index.format,package:plugin.name,version:v.version,dsh:v.engines.dsh,cliVersion,spec},null,2));
