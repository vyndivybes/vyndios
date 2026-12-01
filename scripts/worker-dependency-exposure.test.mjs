import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { workerModuleProvenancePlugin } from './worker-module-provenance.mjs';
import { test } from 'node:test';
import { scanWorkerBundle } from './worker-dependency-exposure.mjs';

async function withBundle(chunks, cb) {
  const root = await mkdtemp(join(tmpdir(), 'vyndi-worker-exposure-'));
  const server = join(root, 'dist', 'server', 'assets');
  await mkdir(server, { recursive: true });
  try {
    for (const [name, content] of Object.entries(chunks)) {
      await writeFile(join(server, name), typeof content === 'string' ? content : JSON.stringify(content));
    }
    await cb(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const map = (sources) => ({version:3, file:'entry.js', sources, names:[], mappings:''});

test('identifies picomatch module present in worker sourcemap', async () => {
  await withBundle({'entry.js':'export default {};', 'entry.js.map':map(['../../src/server.ts','../../../node_modules/picomatch/lib/picomatch.js'])}, async root => {
    const report=await scanWorkerBundle(root);
    assert.equal(report.verdict,'PRESENT');
    assert.equal(report.matches.length,1);
    assert.match(report.matches[0].source,/picomatch/);
  });
});

test('confirms no picomatch only when every worker JS has source-map evidence', async () => {
  await withBundle({'entry.js':'export default {};', 'entry.js.map':map(['../../src/server.ts'])}, async root => {
    const report=await scanWorkerBundle(root);
    assert.equal(report.verdict,'NOT_DETECTED_IN_COVERED_BUNDLE');
    assert.equal(report.jsCount,1);
    assert.equal(report.mapCount,1);
    assert.deepEqual(report.uncovered,[]);
  });
});

test('reports inconclusive if any JS chunk lacks a map', async () => {
  await withBundle({'entry.js':'export default {};','other.js':'export default {};','entry.js.map':map(['../../src/server.ts'])}, async root => {
    const report=await scanWorkerBundle(root);
    assert.equal(report.verdict,'INCONCLUSIVE');
    assert.ok(report.uncovered.some(name=>name.endsWith('other.js')));
  });
});

test('reports inconclusive if sourcemaps are missing', async () => {
  await withBundle({'entry.js':'export default {};'}, async root => {
    const report=await scanWorkerBundle(root);
    assert.equal(report.verdict,'INCONCLUSIVE');
  });
});

test('reports inconclusive if sourcemap cannot be parsed', async () => {
  await withBundle({'entry.js':'export default {};','entry.js.map':'not json'}, async root => {
    const report=await scanWorkerBundle(root);
    assert.equal(report.verdict,'INCONCLUSIVE');
    assert.equal(report.invalidMaps.length,1);
  });
});

const bytes='export default {};';
const digest=createHash('sha256').update(bytes).digest('hex');
async function writeManifest(root,entry,sourceSha='test-sha') {
  await writeFile(join(root,'dist','worker-module-provenance.json'),JSON.stringify({version:1,sourceSha,chunks:{'assets/entry.js':entry}}));
}
test('build module metadata covers an unmapped chunk only when exact emitted bytes match',async()=>{
  await withBundle({'entry.js':bytes},async root=>{
    const plugin=workerModuleProvenancePlugin(root);
    await plugin.writeBundle({dir:join(root,'dist','server')},{'assets/entry.js':{type:'chunk',modules:{'/repo/src/entry.ts':{}}}});
    const report=await scanWorkerBundle(root,{requireModuleProvenance:true});
    assert.equal(report.verdict,'NOT_DETECTED_IN_COVERED_BUNDLE');
    assert.equal(report.moduleCoveredCount,1);
  });
});
test('tampered bytes, empty module metadata, stale source SHA and missing manifest remain HOLD',async()=>{
  await withBundle({'entry.js':bytes},async root=>{
    assert.equal((await scanWorkerBundle(root,{requireModuleProvenance:true})).verdict,'INCONCLUSIVE');
    for(const entry of [{sha256:'a'.repeat(64),modules:['src/entry.ts']},{sha256:digest,modules:[]}]) {
      await writeManifest(root,entry);
      assert.equal((await scanWorkerBundle(root,{requireModuleProvenance:true,expectedSha:'test-sha'})).verdict,'INCONCLUSIVE');
    }
    await writeManifest(root,{sha256:digest,modules:['src/entry.ts']},'other-sha');
    assert.equal((await scanWorkerBundle(root,{requireModuleProvenance:true,expectedSha:'test-sha'})).verdict,'INCONCLUSIVE');
  });
});
test('module metadata detects picomatch even if source map has no match',async()=>{
  await withBundle({'entry.js':bytes,'entry.js.map':map(['../../src/server.ts'])},async root=>{
    await writeManifest(root,{sha256:digest,modules:['/repo/node_modules/picomatch/index.js']});
    assert.equal((await scanWorkerBundle(root,{requireModuleProvenance:true,expectedSha:'test-sha'})).verdict,'PRESENT');
  });
});
test('generated asset without map or nonempty module evidence is not silently excluded',async()=>{
  await withBundle({'entry.js':bytes,'asset.js':bytes},async root=>{
    await writeManifest(root,{sha256:digest,modules:['src/entry.ts']});
    const report=await scanWorkerBundle(root,{requireModuleProvenance:true});
    assert.equal(report.verdict,'INCONCLUSIVE');
    assert.deepEqual(report.uncovered,['assets/asset.js']);
  });
});

test('pure ESM forwarding chain is covered transitively only through a mapped local target',async()=>{
  await withBundle({'entry.js':bytes,'entry.js.map':map(['src/entry.ts']),'alias.js':'export {default} from "./entry.js";','forward.js':'import X from "./alias.js"; export {X as default};'},async root=>{
    const report=await scanWorkerBundle(root);
    assert.equal(report.verdict,'NOT_DETECTED_IN_COVERED_BUNDLE');
    assert.equal(report.forwardingCovered.length,2);
  });
});
test('side effects, external imports, missing targets and cyclic forwarding remain uncovered',async()=>{
  await withBundle({'entry.js':bytes,'entry.js.map':map(['src/entry.ts']),'external.js':'export * from "picomatch";','missing.js':'export * from "./missing-target.js";','effect.js':'import X from "./entry.js"; X(); export {X};','cycle1.js':'export * from "./cycle2.js";','cycle2.js':'export * from "./cycle1.js";'},async root=>{
    const report=await scanWorkerBundle(root);
    assert.equal(report.verdict,'INCONCLUSIVE');
    assert.equal(report.uncovered.length,5);
  });
});
