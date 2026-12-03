'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),cp=require('node:child_process');
test('exporter import and rejected input never invoke a compiler, downloader or process',async()=>{
 const original=cp.spawn;let spawns=0;cp.spawn=()=>{spawns++;throw Error('UNEXPECTED_EXPORT_PROCESS');};
 try{const {exportResources}=require('./export-phase30-diagnostic-resources.cjs');for(const input of [undefined,'','x','a'.repeat(41),{}])await assert.rejects(exportResources(input),/RESOURCE_EXPORT_INPUT/);assert.equal(spawns,0);}finally{cp.spawn=original;}
});
test('exporter uses only fixed final-assembly destination and labels output as pending operator approval',()=>{
 const source=require('node:fs').readFileSync(require.resolve('./export-phase30-diagnostic-resources.cjs'),'utf8');
 assert(source.includes("path.join(DIST,'processors/phase30-diagnostic')"));assert(source.includes("approval:'REQUIRES_INDEPENDENT_OPERATOR_APPROVAL'"));assert(!source.includes('process.env'));assert(!source.includes('buildProcessors('));assert(!source.includes('downloadArchive('));
});
test('diagnostic resource export preserves the actual existing package graph before destructive Build',()=>{
 const yaml=require('js-yaml'),steps=yaml.load(require('node:fs').readFileSync('.github/workflows/ci.yml','utf8')).jobs.quality.steps;
 const index=steps.findIndex(step=>step.name==='Export diagnostic processor resource descriptor (consistency only)');
 assert(index>=0,'explicit actual exporter step required');
 assert.equal(steps[index-1].name,'Owned PostgreSQL18 with actual pinned VIDEO native originals');
 assert.equal(steps[index+2].name,'Build');
 assert(steps[index].run.includes('node --test scripts/export-phase30-diagnostic-resources.test.cjs'));
 assert(steps[index].run.includes('node scripts/export-phase30-diagnostic-resources.cjs "$GITHUB_SHA"'));
 assert(!/download|build:attachments|npm run build/.test(steps[index].run));
 assert.equal(steps[index+1].with.path,'dist/processors/phase30-diagnostic/resources.json');
 assert.equal(steps[index+1].with['if-no-files-found'],'error');
});
