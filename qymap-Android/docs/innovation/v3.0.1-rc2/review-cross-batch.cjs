const E=require('../../../qymap-app/src/main/assets/lumina/lumina-v3-engine.js');
const spotsById={},edges={};for(const id of ['M','A','B','C']){spotsById[id]={spotId:id,name:id,tags:id==='C'?['咖啡']:[],minStayMin:20,costFen:id==='C'?3500:0};for(const j of ['M','A','B','C'])edges[id+'->'+j]={minutes:10}}
const ctx={spotsById,edges,meetingSpotId:'M',candidateSpotIds:['A','B','C'],startMin:840,members:[{id:'A',prefs:['咖啡']},{id:'B'},{id:'C'}]};const qs=[{id:'budget',member:'A',options:[{field:'budgetTotalFen',value:3000},{field:'budgetPerPersonFen',value:3000}]},...['A','B','C'].map((member,i)=>({member,id:'time'+i,options:[{field:'returnByMin',value:1050+i*10},{field:'departLastByMin',value:1050+i*10}]}))];
const assert=require('node:assert/strict');
let failures=0;
for(const order of [qs,qs.slice().reverse()]){
 const d=E.rankClarificationQuestions(ctx,order,{minStops:2,maxStops:3});
 const r=d.commonBestRoute;
 console.log(order.map(x=>x.id),d.status,r?.seqIds,r?.totalGroupCostFen);
 if(!d.shouldAsk && r) for(const opt of qs[0].options){
   const check=E.evaluateRoute(r.seqIds,E.applyOptionToCtx(ctx,'A',opt));
   if(check.status!=='feasible'){ console.log(opt.field,check.reason);failures++; }
 }
}
assert.equal(failures,0,'共同路线在未决预算解释下违规');
