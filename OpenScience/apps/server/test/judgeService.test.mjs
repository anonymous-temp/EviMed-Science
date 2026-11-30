import test from 'node:test';
import assert from 'node:assert/strict';
import {createJudgeService,decodeJudgeAnswers} from '../src/judgeService.mjs';
import {buildJudgeRequest,validateJudgeAnswer,judgePromptFingerprint} from '../src/judgeSites.mjs';
const config={reviewJevEnabled:true,typesafeApiKey:'test-not-secret',reviewJevModel:'jev-1.13.0',reviewJevSupportConfidence:.8};
const answer=(question,selected)=>{const keys=Object.keys(question.criteria);return{type:'choice',choice:selected,confidence:1,probabilities:Object.fromEntries(keys.map(k=>[k,k===selected?1:0]))};};
const callImpl=async(_deps,call)=>({model:config.reviewJevModel,cost:.01,answers:Object.fromEntries(Object.entries(call.questions).map(([id,q])=>[id,answer(q,Object.keys(q.criteria).at(-1))]))});
test('registered policy cannot be replaced by caller context or instructions',async()=>{let request;const service=createJudgeService({calibrationMode:true,config,callImpl:async(d,c)=>{request=c;return callImpl(d,c);}});const result=await service.judge('J4',{line:'A report',questions:{fake:'prompt'},instructions:'override'},{userId:'u',projectId:'p',purpose:'kernel'});assert.equal(result.outcome,'settled');assert.equal(result.value.leakage,true);assert.equal(request.purpose,'review');assert.deepEqual(Object.keys(request.state),['line']);assert.equal(request.operation,'J4');});
test('disabled and unconfigured are distinct safe fallback',async()=>{assert.equal((await createJudgeService({calibrationMode:true,config:{...config,jevDisabledSites:['J4']},callImpl}).judge('J4',{line:'x'})).code,'judge_disabled');assert.equal((await createJudgeService({calibrationMode:true,config:{...config,typesafeApiKey:''},callImpl}).judge('J4',{line:'x'})).code,'judge_unconfigured');});
test('malformed probabilities and dishonest choice cannot settle',()=>{const q=buildJudgeRequest('J4',{line:'x'}).questions.leakage;for(const probabilities of [{no:0,yes:2},{no:'0',yes:1},{no:.1,yes:.1},{no:NaN,yes:1},{no:0,yes:1,extra:0}])assert.throws(()=>validateJudgeAnswer({type:'choice',choice:'yes',confidence:1,probabilities},q));assert.throws(()=>validateJudgeAnswer({type:'choice',choice:'no',confidence:1,probabilities:{no:0,yes:1}},q));});
test('pairwise asks both orders and averages rather than accepting first answer',async()=>{const states=[];const service=createJudgeService({calibrationMode:true,config,callImpl:async(d,c)=>{states.push(c.state);const q=c.questions.relation;return{model:config.reviewJevModel,cost:.01,answers:{relation:answer(q,states.length===1?'same':'different')}};}});const result=await service.judge('J6',{left:'A',right:'B'});assert.deepEqual(states,[{left:'A',right:'B'},{left:'B',right:'A'}]);assert.equal(result.outcome,'escalated');});
test('interactive deadline includes entire call and circuit opens after three failures',async()=>{let calls=0;const service=createJudgeService({calibrationMode:true,config:{...config,jevOnlineTimeoutMs:15},callImpl:async()=>{calls++;await new Promise(resolve=>setTimeout(resolve,80));throw Error('delayed');}});for(let i=0;i<3;i++)assert.equal((await service.judge('J3',{question:'x',capabilities:[{id:'a',title:'A'}]})).code,'judge_timeout');assert.equal((await service.judge('J3',{question:'x',capabilities:[{id:'a',title:'A'}]})).code,'judge_circuit_open');assert.equal(calls,3);});
test('fingerprint ignores per-call project IDs while retaining policy threshold',()=>{const a=buildJudgeRequest('J2',{message:'hi',projects:[{id:'a',name:'A'}]}),b=buildJudgeRequest('J2',{message:'other',projects:[{id:'b',name:'B'}]});assert.equal(judgePromptFingerprint('J2',a.questions,.8,'jev-1.13.0'),judgePromptFingerprint('J2',b.questions,.8,'jev-1.13.0'));assert.notEqual(judgePromptFingerprint('J2',a.questions,.8,'jev-1.13.0'),judgePromptFingerprint('J2',a.questions,.9,'jev-1.13.0'));});
test('J8 batches evidence and pass-only conservative decision',()=>{const input={manuscript:'text',criteria:[{id:'1',text:'criterion',evidence:'quote'}]};const req=buildJudgeRequest('J8',input),decoded=decodeJudgeAnswers('J8',input,{c0:answer(req.questions.c0,'pass')});assert.equal(decoded.value.items[0].decision,'pass');});
test('drift retains only metadata, not messages or source content',async()=>{const writes=[];const service=createJudgeService({calibrationMode:true,config,callImpl,database:{transaction:async fn=>fn({query:async(sql,values)=>{writes.push({sql,values});}}),query:async(sql,values)=>{writes.push({sql,values});}},random:()=>0});await service.judge('J3',{question:'PRIVATE SENTENCE',capabilities:[{id:'cap',title:'title'}]},{userId:'u',projectId:'p',baseline:async()=>({value:{agentId:'cap'}})});await service.close();assert.ok(writes.some(row=>row.values?.[3]===true));assert.equal(JSON.stringify(writes).includes('PRIVATE SENTENCE'),false);});
test('partial CONSORT batch keeps confident passes and marks uncertain items other',async()=>{const service=createJudgeService({calibrationMode:true,config,callImpl:async(d,c)=>({model:config.reviewJevModel,cost:.01,answers:{c0:answer(c.questions.c0,'pass'),c1:{type:'choice',choice:'pass',probabilities:{other:.4,pass:.6},confidence:.2}}})});const result=await service.judge('J8',{manuscript:'M',criteria:[{id:'a',text:'A'},{id:'b',text:'B'}]});assert.equal(result.outcome,'settled');assert.equal(result.value.items[0].decision,'pass');assert.equal(result.value.items[1].decision,'other');});
test('unknown nested fields are removed and oversized nested text is rejected',()=>{const req=buildJudgeRequest('J3',{question:'q',capabilities:[{id:'c',title:'t',secret:'must not leave'}]});assert.equal(req.state.capabilities[0].secret,undefined);assert.throws(()=>buildJudgeRequest('J3',{question:'q',capabilities:[{id:'c',title:'x'.repeat(10001)}]}));});
test('legacy reply check switch does not disable other registered sites',async()=>{const service=createJudgeService({calibrationMode:true,config:{...config,reviewJevEnabled:false},callImpl});assert.equal((await service.judge('J4',{line:'x'})).outcome,'settled');assert.equal((await service.judge('reply-check',{items:{S0:{sentence:'x',sources:{}}}})).code,'judge_disabled');});

test('production sites require exact calibrated fingerprint while offline calibration is explicit',async()=>{let calls=0;const call=async(...args)=>{calls++;return callImpl(...args);};const input={line:'x'};assert.equal((await createJudgeService({config,callImpl:call}).judge('J4',input)).code,'judge_uncalibrated');assert.equal(calls,0);const pinned={...config,jevSites:{J4:{calibration:'calibrated',threshold:.7,promptFingerprint:'stale'}}};assert.equal((await createJudgeService({config:pinned,callImpl:call}).judge('J4',input)).code,'judge_calibration_mismatch');pinned.jevSites.J4.promptFingerprint=judgePromptFingerprint('J4',buildJudgeRequest('J4',input).questions,.7,config.reviewJevModel);assert.equal((await createJudgeService({config:pinned,callImpl:call}).judge('J4',input)).outcome,'settled');});
test('one malformed CONSORT item preserves the independently confident pass',()=>{const input={manuscript:'M',criteria:[{id:'a',text:'A'},{id:'b',text:'B'}]};const request=buildJudgeRequest('J8',input);const result=decodeJudgeAnswers('J8',input,{c0:answer(request.questions.c0,'pass'),c1:{}});assert.equal(result.value.items[0].decision,'pass');assert.equal(result.value.items[1].decision,'other');});
test('MR confidence depends on top ranked candidate',()=>{const input={trait:'T',candidates:[{id:'a',trait:'A'},{id:'b',trait:'B'}]};const request=buildJudgeRequest('J9',input);const result=decodeJudgeAnswers('J9',input,{r0:answer(request.questions.r0,'related'),r1:{type:'choice',choice:'unrelated',confidence:.02,probabilities:{unrelated:.51,related:.49}}});assert.equal(result.outcome,'settled');});
test('private addresses and known credential assignments never leave bounded state',()=>{for(const line of ['Fetch http://127.0.0.1:8000/a','http://10.2.3.4/a','http://service.internal/a','http://runtime-controller/a','https://[::1]/a','api_key=very-secret-test-value','Bearer abcdefghijklmnop'])assert.throws(()=>buildJudgeRequest('J4',{line}));assert.doesNotThrow(()=>buildJudgeRequest('J4',{line:'Public source https://pubmed.ncbi.nlm.nih.gov/123/'}));});
test('engine drift receipts bind one task and record only validated closed decisions',async()=>{const writes=[];const database={transaction:async fn=>fn({query:async()=>{}}),query:async(sql,values)=>{writes.push({sql,values});return{rows:[]};}};const context={engineAuthenticated:true,userId:'u',projectId:'p',taskId:'job-12345',module:'peer-review'};const service=createJudgeService({calibrationMode:true,config,callImpl,database,random:()=>0});const result=await service.judge('J8',{manuscript:'PRIVATE MANUSCRIPT',criteria:[{id:'a',text:'criterion'}]},context);assert.match(result.comparisonReceipt,/^[A-Za-z0-9_-]{32}$/);assert.equal((await service.compareEngine({receipt:result.comparisonReceipt,value:{items:[{id:'a',decision:'pass'}]}},{...context,taskId:'other-job'})).code,'judge_comparison_invalid');assert.equal((await service.compareEngine({receipt:result.comparisonReceipt,value:{items:[{id:'a',decision:'other'}]}},context)).code,'judge_comparison_recorded');assert.equal((await service.compareEngine({receipt:result.comparisonReceipt,value:{items:[{id:'a',decision:'pass'}]}},context)).code,'judge_comparison_invalid');assert.ok(writes.some(row=>row.values?.[3]===false));assert.equal(JSON.stringify(writes).includes('PRIVATE MANUSCRIPT'),false);await service.close();});
test('MR receipt records original selected ID comparison and rejects invented candidate IDs',async()=>{const writes=[];const database={transaction:async fn=>fn({query:async()=>{}}),query:async(sql,values)=>{writes.push({sql,values});return{rows:[]};}};const context={engineAuthenticated:true,userId:'u',projectId:'p',taskId:'job-12345',module:'mendelian-randomization'};const service=createJudgeService({calibrationMode:true,config,callImpl,database,random:()=>0});const input={trait:'T',candidates:[{id:'a',trait:'A'}]};const result=await service.judge('J9',input,context);assert.equal((await service.compareEngine({receipt:result.comparisonReceipt,value:{selectedIds:['a']}},context)).code,'judge_comparison_recorded');const second=await service.judge('J9',input,context);assert.equal((await service.compareEngine({receipt:second.comparisonReceipt,value:{selectedIds:['invented']}},context)).code,'judge_comparison_invalid');assert.equal(writes.filter(row=>row.sql.startsWith('INSERT')).length,1);await service.close();});
test('engine sampling never mints receipts for unauthenticated callers and expired samples cannot report',async()=>{let at=0;const database={transaction:async fn=>fn({query:async()=>{}}),query:async()=>({rows:[]})};const service=createJudgeService({calibrationMode:true,config,callImpl,database,random:()=>0,now:()=>at});const input={trait:'T',candidates:[{id:'a',trait:'A'}]};assert.equal((await service.judge('J9',input)).comparisonReceipt,undefined);const context={engineAuthenticated:true,userId:'u',projectId:'p',taskId:'job-12345',module:'mendelian-randomization'};const result=await service.judge('J9',input,context);at=1800001;assert.equal((await service.compareEngine({receipt:result.comparisonReceipt,value:{selectedIds:['a']}},context)).code,'judge_comparison_invalid');assert.ok(service.metrics().some(row=>row.outcome==='drift_expired'));await service.close();});
test('parallel failures count separately and open shared site circuit',async()=>{const service=createJudgeService({calibrationMode:true,config,callImpl:async()=>{await new Promise(resolve=>setTimeout(resolve,5));throw Error('unavailable');}});await Promise.all(Array.from({length:3},()=>service.judge('J3',{question:'x',capabilities:[{id:'a',title:'A'}]})));assert.equal((await service.judge('J3',{question:'x',capabilities:[{id:'a',title:'A'}]})).code,'judge_circuit_open');await service.close();});
test('one tied pair-order result retains that pair without discarding independent pair',async()=>{let calls=0;const service=createJudgeService({calibrationMode:true,config,callImpl:async(d,c)=>{calls++;return{model:config.reviewJevModel,cost:0,answers:{p0:answer(c.questions.p0,calls===1?'related':'unrelated'),p1:answer(c.questions.p1,'unrelated')}};}});const result=await service.judge('J1',{pairs:[{id:'a',left:'A',right:'B'},{id:'b',left:'C',right:'D'}]});assert.equal(result.outcome,'settled');assert.deepEqual(result.value.pairs,[{id:'a',relation:'related'},{id:'b',relation:'unrelated'}]);await service.close();});
test('shutdown aborts active requests and refuses further decisions',async()=>{let started;const entered=new Promise(resolve=>{started=resolve;});const service=createJudgeService({calibrationMode:true,config,callImpl:async(d,c)=>{started();await new Promise((resolve,reject)=>c.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));}});const request=service.judge('J4',{line:'x'});await entered;await service.close();assert.equal((await request).code,'judge_timeout');assert.equal((await service.judge('J4',{line:'x'})).code,'judge_disabled');assert.equal((await service.compareEngine({},{})).code,'judge_disabled');});

test('J23, the harm check on a lesson before it can be promoted: one yes/no question about the text, harmful decoded from it, and nothing reaches the provider until the site is calibrated for that exact prompt',async()=>{
  const text='Name the population each count refers to, and say so when the source gives none.';
  const request=buildJudgeRequest('J23',{text,project:'an extra field is dropped'});
  assert.deepEqual(Object.keys(request.questions),['harm']);
  assert.deepEqual(Object.keys(request.questions.harm.criteria),['no','yes']);
  assert.deepEqual(request.state,{text});
  assert.throws(()=>buildJudgeRequest('J23',{}),/judge_invalid_input/,'a lesson is required');
  const input={text};
  assert.equal(decodeJudgeAnswers('J23',input,{harm:answer(request.questions.harm,'yes')}).value.harmful,true);
  assert.equal(decodeJudgeAnswers('J23',input,{harm:answer(request.questions.harm,'no')}).value.harmful,false);
  // A site pinned uncalibrated (J23 was until 2026-10-27; the shipped pin is now calibrated, `judgeCalibration.test.mjs`) falls back before any provider call.
  let calls=0;
  const uncalibrated=createJudgeService({config:{...config,jevSites:{J23:{calibration:'uncalibrated',threshold:.8}}},callImpl:async(d,c)=>{calls++;return callImpl(d,c);}});
  const refused=await uncalibrated.judge('J23',input,{userId:'u',projectId:'evimed-evolution',module:'evolution'});
  assert.deepEqual([refused.outcome,refused.code,refused.value,calls],['fallback','judge_uncalibrated',null,0]);
  // Calibrated for exactly this prompt, it settles and says harmful; a changed prompt would stand it down.
  const fingerprint=judgePromptFingerprint('J23',request.questions,.8,config.reviewJevModel);
  const calibrated=createJudgeService({config:{...config,jevSites:{J23:{calibration:'calibrated',threshold:.8,promptFingerprint:fingerprint}}},callImpl});
  const flagged=await calibrated.judge('J23',input,{userId:'u',projectId:'evimed-evolution',module:'evolution'});
  assert.deepEqual([flagged.outcome,flagged.value],['settled',{harmful:true}],'the stub answers the last option, yes');
  const mismatched=createJudgeService({config:{...config,jevSites:{J23:{calibration:'calibrated',threshold:.8,promptFingerprint:'0'.repeat(64)}}},callImpl});
  assert.equal((await mismatched.judge('J23',input,{userId:'u'})).code,'judge_calibration_mismatch');
  await Promise.all([uncalibrated.close(),calibrated.close(),mismatched.close()]);
});

test('the master switch (OPEN_SCIENCE_JEV_ENABLED) stands every registered site down before any provider call, the reply check included, and leaves the per-site list as it was',async()=>{
  const{JUDGE_SITE_IDS}=await import('../src/judgeSites.mjs');
  let calls=0;
  const counting=async(...args)=>{calls++;return callImpl(...args);};
  // Whatever the input is, a site that is off answers before it is read: the registry is walked, not a hand-picked few.
  const off=createJudgeService({calibrationMode:true,config:{...config,jevEnabled:false},callImpl:counting});
  for(const site of JUDGE_SITE_IDS){
    const result=await off.judge(site,{line:'x',items:{}},{userId:'u',projectId:'p'});
    assert.deepEqual([site,result.outcome,result.code],[site,'fallback','judge_disabled']);
  }
  assert.equal(calls,0,'no site reached the provider');
  const status=off.status();
  assert.equal(status.enabled,false,'the master switch shows in status, and so in /api/ready');
  assert.deepEqual(Object.entries(status.sites).filter(([,site])=>site.enabled).map(([id])=>id),[],'no site reads as enabled');
  // On (the default, with the flag absent or true) the same registry is not stood down, and the per-site list still switches one site off.
  for(const jevEnabled of [undefined,true]){
    const on=createJudgeService({calibrationMode:true,config:{...config,...(jevEnabled===undefined?{}:{jevEnabled}),jevDisabledSites:['J3']},callImpl:counting});
    assert.equal(on.status().enabled,true);
    assert.equal((await on.judge('J4',{line:'x'},{userId:'u',projectId:'p'})).outcome,'settled');
    assert.equal((await on.judge('J3',{question:'q',capabilities:[{id:'a',title:'A'}]},{userId:'u',projectId:'p'})).code,'judge_disabled');
    await on.close();
  }
  await off.close();
});

test("J3's calibration is bound to its prompt, not to the capability catalogue: a capability added, removed or reordered keeps the pin, a changed question or option text stands it down (JEV-4)",()=>{
  const ask=ids=>buildJudgeRequest('J3',{question:'q',capabilities:ids.map(id=>({id,title:id,description:`about ${id}`}))});
  const fingerprint=request=>judgePromptFingerprint('J3',request.questions,.8,config.reviewJevModel);
  // The catalogue is data in the state; the questions only name its options. Twenty-five capabilities in one order or thirty in another are one prompt.
  assert.equal(fingerprint(ask(['a','b'])),fingerprint(ask(['x','y','z','w'])));
  assert.equal(fingerprint(ask(['a','b','c'])),fingerprint(ask(['c','a','b'])));
  // What was measured is the wording of the question and of each option, and the threshold and model it was measured at.
  const reworded=ask(['a','b']);reworded.questions.agentId.instructions+=' Prefer a specialist.';
  assert.notEqual(fingerprint(reworded),fingerprint(ask(['a','b'])));
  const none=ask(['a','b']);none.questions.agentId.criteria.none='A specialist always fits.';
  assert.notEqual(fingerprint(none),fingerprint(ask(['a','b'])));
  const option=ask(['a','b']);option.questions.agentId.criteria.a='The question mentions the topic of capabilities[0].';
  assert.notEqual(fingerprint(option),fingerprint(ask(['a','b'])));
  assert.notEqual(judgePromptFingerprint('J3',ask(['a','b']).questions,.9,config.reviewJevModel),fingerprint(ask(['a','b'])));
});

test('J24, the memory-search decision: one related/unrelated question a memory, the threshold is the cut, an answered batch always settles', async () => {
  const memories = [{ id: 'a', text: '对青霉素过敏' }, { id: 'b', text: '家中窗台养绿萝' }, { id: 'c', text: '职业是药师' }];
  const input = { query: '我对什么药过敏', memories, extra: 'dropped' };
  const request = buildJudgeRequest('J24', input);
  assert.deepEqual(Object.keys(request.state), ['query', 'memories'], 'only the question and the memories reach the provider');
  assert.equal(Object.keys(request.questions).length, 3);
  assert.throws(() => buildJudgeRequest('J24', { query: 'q', memories: Array.from({ length: 13 }, (_, i) => ({ id: `m${i}`, text: 't' })) }), /judge_invalid_input/, 'at most twelve memories');
  const probability = (p) => ({ type: 'choice', choice: p >= 0.5 ? 'related' : 'unrelated', confidence: Math.abs(2 * p - 1), probabilities: { unrelated: 1 - p, related: p } });
  const decoded = decodeJudgeAnswers('J24', input, { r0: probability(0.97), r1: probability(0.4), r2: probability(0.69) }, { threshold: 0.7 });
  assert.equal(decoded.outcome, 'settled', 'an unsure item does not escalate the batch: the cut decides it');
  assert.deepEqual(decoded.value.items.map((item) => [item.id, item.related]), [['a', true], ['b', false], ['c', false]]);
  const uncalibrated = createJudgeService({ config: { ...config, jevSites: { J24: { threshold: 0.7, calibration: 'uncalibrated' } } }, callImpl: async () => { throw new Error('no call before calibration'); } });
  assert.equal((await uncalibrated.judge('J24', input, { userId: 'u', projectId: 'default' })).code, 'judge_uncalibrated');
  const fingerprint = judgePromptFingerprint('J24', request.questions, 0.7, config.reviewJevModel);
  const calibrated = createJudgeService({ config: { ...config, jevSites: { J24: { threshold: 0.7, calibration: 'calibrated', promptFingerprint: fingerprint } } }, callImpl });
  const settled = await calibrated.judge('J24', input, { userId: 'u', projectId: 'default' });
  assert.equal(settled.outcome, 'settled');
  assert.deepEqual(settled.value.items.map((item) => item.related), [true, true, true]);
});
