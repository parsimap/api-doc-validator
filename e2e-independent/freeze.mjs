import {readFile,writeFile,readdir,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {SUITE,environmentInfo} from './harness.mjs';
import {cases} from './catalog.mjs';
const freezeFile=path.join(SUITE,'FREEZE.json');
const hash=async file=>createHash('sha256').update(await readFile(path.join(SUITE,file))).digest('hex');
if(process.argv.includes('--verify')){
 const freeze=JSON.parse(await readFile(freezeFile,'utf8'));const changed=[];
 for(const [file,expected]of Object.entries(freeze.sha256))if(await hash(file)!==expected)changed.push(file);
 if(changed.length)throw new Error(`Frozen content changed: ${changed.join(', ')}`);
 console.log(`Verified ${Object.keys(freeze.sha256).length} frozen files; ${freeze.label}`);
}else{
 const label=process.argv.find(v=>v.startsWith('--label='))?.slice(8);if(!label||!/^[A-Za-z0-9._-]+$/.test(label))throw new Error('An existing safe final run label is required');
 try{await access(freezeFile);throw new Error('Freeze already exists; verify it instead');}catch(error){if(error.code!=='ENOENT')throw error;}
 const audit=JSON.parse(await readFile(path.join(SUITE,'.runs',label,'audit.json'),'utf8'));
 for(const key of ['unknownFailing','unexpectedlyPassing','missingCaseExecutions','environmentProblems','unknownLibraryFailures','unexpectedlyPassingLibrary','groupsWithoutEvidence'])if(audit[key]?.length)throw new Error(`Triage incomplete: ${key}`);
 if(audit.caseCount!==cases.length||!audit.packagePassed)throw new Error('Incomplete final execution');
 const environment=await environmentInfo();if(environment.commit!==audit.environment.commit)throw new Error('Target commit moved');
 const drafts=(await readdir(path.join(SUITE,'issues'))).filter(f=>f.endsWith('.md')).sort();
 for(const draft of drafts){const file=path.join(SUITE,'issues',draft);const text=await readFile(file,'utf8');await writeFile(file,text.replace('Status: confirmed local draft; not frozen or published.','Status: frozen independent draft; not published.'));}
 const rootFiles=(await readdir(SUITE)).filter(f=>/\.(mjs|ps1|md|json)$/.test(f)&&f!=='FREEZE.json');
 const files=[...rootFiles,...drafts.map(f=>`issues/${f}`),'observations/IA-Q001-server-prefix.md',`.runs/${label}/summary.json`,`.runs/${label}/audit.json`,`.runs/${label}/selftest.json`,`.runs/${label}/library-conformance.json`,`.runs/${label}-gates.json`,'.runs/mutation-result.json','.runs/mutation-survivor-review.json','.runs/supplemental-results.json'];
 const sha256={};for(const file of files)sha256[file]=await hash(file);
 await writeFile(freezeFile,JSON.stringify({frozenAt:new Date().toISOString(),label,environment,caseCount:cases.length,drafts,conclusions:'Final before any external issue/label/PR lookup. Duplicate review is separate and must not rewrite these files.',sha256},null,2));
 console.log(`Frozen ${drafts.length} independent drafts and ${files.length} evidence/harness files for ${label}`);
}
