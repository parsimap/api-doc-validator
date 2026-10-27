import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {SUITE} from './harness.mjs';
const freeze=JSON.parse(await readFile(path.join(SUITE,'FREEZE.json'),'utf8'));
const directory=path.join(SUITE,'publication');await mkdir(directory,{recursive:true});
const duplicates={'IA-D002':23,'IA-D008':19};const actions=[];
for(const filename of freeze.drafts){
 const id=filename.slice(0,7);const body=await readFile(path.join(SUITE,'issues',filename),'utf8');
 const severity=body.match(/^# \[(S\d) /)[1];const title=body.split('\n')[0].replace(/^# /,'');
 const issue=duplicates[id];const name=`${issue?'comment':'new'}-${id}.md`;
 const payload=issue?`Independently reproduced before reading this issue or earlier acceptance material. These conclusions and wording were frozen at ${freeze.frozenAt}, after final run ${freeze.label} on product commit ${freeze.environment.commit}. This adds independent evidence for the same root cause; it does not change the existing issue's text or classification.\n\n${body}`:body;
 const labels=[id==='IA-D007'?'documentation':'bug','e2e',`severity: ${{S0:'critical',S1:'high',S2:'medium',S3:'low'}[severity]}`];
 if(['IA-D001','IA-D010'].includes(id))labels.push('area: redaction','area: auth','area: safety');
 if(id==='IA-D005')labels.push('area: redaction','area: output');
 if(['IA-D004','IA-D006'].includes(id))labels.push('area: extraction');
 await writeFile(path.join(directory,name),payload);
 actions.push({id,action:issue?'comment':'create-issue',...(issue?{issue}:{title,type:'Bug',typeId:17519802,labels,assignees:[]}),severity,file:`publication/${name}`,sha256:createHash('sha256').update(payload).digest('hex')});
}
await writeFile(path.join(directory,'manifest.json'),JSON.stringify({status:'prepared; awaiting requester publication approval',repository:'parsimap/api-doc-validator',sourceFreezeAt:freeze.frozenAt,newLabels:[{name:'severity: critical',color:'b60205',description:'S0: credential exposure or forbidden unsafe destination/write'}],actions},null,2));
console.log(`Prepared ${actions.filter(a=>a.action==='create-issue').length} new issues and ${actions.filter(a=>a.action==='comment').length} comments; no external mutations`);
