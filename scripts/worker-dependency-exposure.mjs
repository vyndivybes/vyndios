/**
 * Build-derived dependency exposure check for the emitted Cloudflare SSR Worker.
 * It does not replace `npm audit`, source-to-sink review, or scanning the deployed version.
 * A clean finding applies only to the covered build output under dist/server.
 */
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const workerJs = /\.(?:js|mjs|cjs)$/i;
const workerMap = /\.(?:js|mjs|cjs)\.map$/i;
const vulnerableModule = /(?:^|[/\\])picomatch(?:[/\\]|$|@)/i;

// A generated forwarding chunk contains no executable body beyond ESM linkage.
// Prove the grammar with the TypeScript parser, not filenames or size.
function forwardingTargets(code,file,scriptSet) {
  if(code.length>4096) return null;
  const parsed=ts.createSourceFile(file,code,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  if(parsed.parseDiagnostics.length || !parsed.statements.length) return null;
  const targets=new Set();
  for(const stmt of parsed.statements) {
    if(!ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt)) return null;
    if(stmt.attributes || stmt.assertClause || stmt.isTypeOnly) return null;
    const spec=stmt.moduleSpecifier;
    if(!spec) {
      if(!ts.isExportDeclaration(stmt) || !stmt.exportClause || !ts.isNamedExports(stmt.exportClause)) return null;
      continue;
    }
    if(!ts.isStringLiteral(spec) || !/^\.\.?\//.test(spec.text) || /[?#\\\\]/.test(spec.text)) return null;
    const target=resolve(dirname(file),spec.text);
    if(!scriptSet.has(target) || target===file) return null;
    targets.add(target);
  }
  return targets.size ? [...targets] : null;
}

async function walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  const all = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) all.push(...await walk(path));
    else if (entry.isFile()) all.push(path);
  }
  return all;
}

/**
 * @returns {Promise<{verdict:string,jsCount:number,mapCount:number,uncovered:string[],invalidMaps:string[],matches:Array<{chunk:string,source:string}>}>}
 */
export async function scanWorkerBundle(repositoryRoot = process.cwd(), {requireModuleProvenance=false, expectedSha=null}={}) {
  const output = join(resolve(repositoryRoot), 'dist', 'server');
  const files = await walk(output);
  const scripts = files.filter(f => workerJs.test(f));
  const maps = files.filter(f => workerMap.test(f));
  const mapSet = new Set(maps);
  let uncovered = [];
  const proven = new Set();
  const scriptSet = new Set(scripts);
  const forwardingCovered=[];
  const invalidProvenance = [];
  const moduleCovered = [];
  let manifest=null;
  try {
    manifest=JSON.parse(await readFile(join(resolve(repositoryRoot),'dist','worker-module-provenance.json'),'utf8'));
    if(manifest.version!==1 || !manifest.chunks || typeof manifest.chunks!=='object' || Array.isArray(manifest.chunks) ||
        (expectedSha!==null && manifest.sourceSha!==expectedSha)) throw new Error('invalid provenance header');
  } catch(error) {
    if(requireModuleProvenance || error?.code!=='ENOENT') invalidProvenance.push('missing or invalid module provenance manifest');
    manifest=null;
  }
  const invalidMaps = [];
  const matches = [];
  for (const file of maps) {
    let parsed;
    try { parsed = JSON.parse(await readFile(file, 'utf8')); }
    catch { invalidMaps.push(relative(output, file).replaceAll('\\','/')); continue; }
    if (!Array.isArray(parsed.sources) || !parsed.sources.every(s => typeof s === 'string')) {
      invalidMaps.push(relative(output, file).replaceAll('\\','/'));
      continue;
    }
    for (const source of parsed.sources) {
      if (vulnerableModule.test(source.replaceAll('\\','/'))) {
        matches.push({chunk: relative(output, file).replaceAll('\\','/'), source});
      }
    }
  }
  for(const file of scripts) {
    const name=relative(output,file).replaceAll('\\','/');
    const entry=manifest?.chunks[name];
    let moduleProof=false;
    if(entry!==undefined) {
      const actual=createHash('sha256').update(await readFile(file)).digest('hex');
      if(!entry || entry.sha256!==actual || !Array.isArray(entry.modules) ||
          !entry.modules.every(id=>typeof id==='string' && id.length>0)) {
        invalidProvenance.push(name);
      } else {
        for(const source of entry.modules) if(vulnerableModule.test(source.replaceAll('\\','/'))) matches.push({chunk:name,source});
        // Empty module lists and generated assets are not a substitute for source maps.
        moduleProof=entry.modules.length>0;
        if(moduleProof) moduleCovered.push(name);
      }
    }
    if(mapSet.has(file+'.map') || moduleProof) proven.add(file);
    else uncovered.push(file);
  }
  // Transitive closure: no cyclic or unresolved forwarding chain earns coverage.
  let progress=true;
  while(progress) {
    progress=false;
    const remaining=[];
    for(const file of uncovered) {
      const targets=forwardingTargets(await readFile(file,'utf8'),file,scriptSet);
      if(targets && targets.every(target=>proven.has(target))) {
        proven.add(file);
        forwardingCovered.push(relative(output,file).replaceAll('\\\\','/'));
        progress=true;
      } else remaining.push(file);
    }
    uncovered=remaining;
  }
  uncovered=uncovered.map(file=>relative(output,file).replaceAll('\\\\','/'));
  const verdict = matches.length ? 'PRESENT' : !scripts.length || invalidMaps.length || invalidProvenance.length || uncovered.length ? 'INCONCLUSIVE' : 'NOT_DETECTED_IN_COVERED_BUNDLE';
  return { verdict, jsCount: scripts.length, mapCount: maps.length, uncovered, invalidMaps, invalidProvenance, moduleCoveredCount:moduleCovered.length, forwardingCovered, matches };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await scanWorkerBundle(process.cwd(), {requireModuleProvenance:process.argv.includes('--require-module-provenance'),expectedSha:process.env.GITHUB_SHA??null});
  console.log('[worker-dependency-exposure]', JSON.stringify({
    ...report,
    sourceSha: process.env.GITHUB_SHA ?? null,
    warning: 'Source-map and hash-bound build-module provenance only. This is not an npm-audit pass or proof that the deployed version is safe.',
  }));
  if (report.verdict !== 'NOT_DETECTED_IN_COVERED_BUNDLE') process.exitCode = 1;
}
