import {guestActions} from "./capstone.ts";
import {handleLearnerRequest} from "./handler.ts";
import template from "../../../src/lib/securityPlusCapstone.json" with {type:"json"};

function equal(actual:unknown,expected:unknown) {
  if (JSON.stringify(actual)!==JSON.stringify(expected)) throw new Error("Expected "+JSON.stringify(expected)+", received "+JSON.stringify(actual));
}
const labId="6b18c8a02889d6bcf01c76b2";
const a={id:"a".repeat(24),email:"a@example.invalid",role:"user"};
const b={id:"b".repeat(24),email:"b@example.invalid",role:"user"};
const teacher={id:"c".repeat(24),email:"staff@example.invalid",role:"admin"};

function fixture() {
  let seq=0, clock=0;
  const tables:Record<string,any[]>={User:[a,b,teacher],LabTemplate:[{...template,id:labId}]};
  const clone=(v:any)=>structuredClone(v);
  const entities=new Proxy({} as any,{get(_target,key:string){
    const rows=tables[key] ||= [];
    return {
      filter:async(q:any,order?:string,limit=100)=>{
        const matched=rows.filter(r=>Object.entries(q).every(([key,term]:any)=>typeof term==="object" && term.$gte ? r[key]>=term.$gte : r[key]===term));
        return clone((order?.startsWith("-")?matched.reverse():matched).slice(0,limit));
      },
      create:async(data:any)=>{const r={...clone(data),id:(++seq).toString(16).padStart(24,"0"),created_date:new Date(Date.now()-30000+clock++).toISOString()};rows.push(r);return clone(r);},
      updateMany:async(q:any,data:any)=>{
        const matched=rows.filter(r=>Object.entries(q).every(([k,v])=>v===null?r[k]==null:r[k]===v));
        matched.forEach(r=>Object.assign(r,clone(data.$set)));
        return {success:true,updated:matched.length,has_more:false};
      },
      update:async(id:string,data:any)=>{const r=rows.find(x=>x.id===id);if(!r)throw new Error("Missing row");Object.assign(r,clone(data));return clone(r);},
    };
  }});
  const client=(user:any)=>({auth:{me:async()=>user},asServiceRole:{entities}});
  const api=async(user:any,action:string,fields:any={})=>{
    const res=await handleLearnerRequest(new Request("https://example.invalid/",{method:"POST",body:JSON.stringify({action:"capstoneCase"+action,...fields})}),client(user));
    return {status:res.status,body:await res.json()};
  };
  const stacks=new Map<string,any>(),commands=new Map<string,any>(),sent:string[]=[];
  let awsCalls=0, account="935838375949";
  const xml=(action:string,body:string)=>new Response("<"+action+"Response>"+body+"</"+action+"Response>");
  const fakeFetch=async(url:any,init:any)=>{
    awsCalls++;
    const endpoint=new URL(String(url));const q=new URLSearchParams(init?.body||endpoint.search.slice(1));
    const ssm=endpoint.hostname.startsWith("ssm."),action=ssm?init.headers["x-amz-target"].split(".").pop():q.get("Action");
    if(action==="GetCallerIdentity")return xml(action,"<GetCallerIdentityResult><Account>"+account+"</Account></GetCallerIdentityResult>");
    if(action==="DescribeImages")return xml(action,"<imagesSet><item><imageId>ami-0123456789abcdef0</imageId></item></imagesSet>");
    if(action==="DescribeInstanceTypeOfferings")return xml(action,"<instanceTypeOfferingSet><item><location>us-east-1a</location></item></instanceTypeOfferingSet>");
    if(action==="ValidateTemplate")return xml(action,"<ValidateTemplateResult/>");
    const name=q.get("StackName")||"";
    if(action==="CreateStack"){
      if(stacks.has(name)) throw new Error("Unexpected duplicate AWS launch");
      const id="arn:aws:cloudformation:us-east-1:935838375949:stack/"+name+"/"+crypto.randomUUID();
      const tags=Object.fromEntries([1,2,3].map(i=>[q.get("Tags.member."+i+".Key")!,q.get("Tags.member."+i+".Value")]));
      const expires=q.get("Parameters.member.4.ParameterValue");
      const machine=Number(name.slice(-2))*1000;
      const stack={id,name,tags,expires,status:"CREATE_COMPLETE",machine};
      stacks.set(name,stack);stacks.set(id,stack);
      return xml(action,"<CreateStackResult><StackId>"+id+"</StackId></CreateStackResult>");
    }
    if(action==="DescribeStacks"){
      const s=stacks.get(name);
      if(!s || (s.status==="DELETE_COMPLETE" && name===s.name))return new Response("<ErrorResponse><Error><Code>ValidationError</Code><Message>Stack does not exist</Message></Error></ErrorResponse>",{status:400});
      const tags=Object.entries(s.tags).map(([k,v])=>"<member><Key>"+k+"</Key><Value>"+v+"</Value></member>").join("");
      const outputs=["Client","Firewall","Server"].map((role,i)=>"<member><OutputKey>"+role+"InstanceId</OutputKey><OutputValue>i-"+(s.machine+i)+"</OutputValue></member>").join("");
      return xml(action,"<DescribeStacksResult><Stacks><member><StackId>"+s.id+"</StackId><StackStatus>"+s.status+"</StackStatus><Tags>"+tags+"</Tags><Outputs>"+outputs+"</Outputs><Parameters><member><ParameterKey>ExpiresAtUtc</ParameterKey><ParameterValue>"+s.expires+"</ParameterValue></member></Parameters></member></Stacks></DescribeStacksResult>");
    }
    if(action==="DeleteStack"){const s=stacks.get(name);if(!s||name!==s.id)throw new Error("Deletion must use the immutable stack ID");s.status="DELETE_COMPLETE";return xml(action,"<DeleteStackResult/>");}
    if(action==="SendCommand"){
      const payload=JSON.parse(init.body);const id=crypto.randomUUID();
      if(payload.InstanceIds.length!==1)throw new Error("Expected a single owned guest");
      const target=payload.InstanceIds[0],step=payload.Comment.split(": ").pop();sent.push(target+":"+step);
      commands.set(id,{target,step,success:true});
      return Response.json({Command:{CommandId:id}});
    }
    if(action==="GetCommandInvocation"){
      const p=JSON.parse(init.body),c=commands.get(p.CommandId);
      if(!c || c.target!==p.InstanceId)throw new Error("Command target mismatch");
      return Response.json({Status:c.success?"Success":"Failed",ResponseCode:c.success?0:1,StandardOutputContent:c.step});
    }
    throw new Error("Unexpected AWS action "+action);
  };
  return {api,tables,commands,stacks,sent,fakeFetch,calls:()=>awsCalls,setAccount:(value:string)=>{account=value;}};
}
async function withFixture(run:(f:ReturnType<typeof fixture>)=>Promise<void>){
  const f=fixture(),before=globalThis.fetch;
  const keys=["AWS_LEARNER_ACCESS_KEY_ID","AWS_LEARNER_SECRET_ACCESS_KEY"];
  const values=keys.map(k=>Deno.env.get(k));
  keys.forEach(k=>Deno.env.set(k,"EXAMPLE_FOR_UNIT_TESTS"));
  globalThis.fetch=f.fakeFetch;
  try {await run(f);} finally {globalThis.fetch=before;keys.forEach((k,i)=>values[i]===undefined?Deno.env.delete(k):Deno.env.set(k,values[i]!));}
}
const open=(f:ReturnType<typeof fixture>,u:any,seat:number)=>f.api(teacher,"Open",{template_id:labId,user_id:u.id,seat,confirm:"OPEN_ONE_WINDOW"});
const start=(f:ReturnType<typeof fixture>,u:any,id:string)=>f.api(u,"Start",{case_id:id,confirm:"START_ONE_SEAT"});

Deno.test("two assigned capstones isolate rosters, private guests, submissions, marking, and retained scores",()=>withFixture(async f=>{
  const ca=(await open(f,a,1)).body.seat.id,cb=(await open(f,b,2)).body.seat.id;
  equal((await open(f,a,1)).body.seat.id,ca);
  equal((await open(f,b,1)).status,409);
  equal((await f.api(a,"List")).body.cases.map((r:any)=>r.id),[ca]);
  equal((await f.api(b,"List")).body.cases.map((r:any)=>r.id),[cb]);
  equal((await f.api(teacher,"List",{view:"instructor"})).body.cases.length,2);
  const before=f.calls();
  for(const action of ["Read","Start","Status","Submit","Step","Poll","Mark","Finish"])equal((await f.api(a,action,{case_id:cb})).status,403);
  equal((await f.api(b,"List",{view:"instructor"})).status,403);
  equal((await f.api(null,"List")).status,401);equal(f.calls(),before);
  equal((await start(f,a,ca)).status,200);equal((await start(f,b,cb)).status,200);
  equal((await start(f,a,ca)).status,200);equal(f.stacks.size,4);
  const perform=async(user:any,id:string,step:string,success=true)=>{
    const sent=await f.api(user,"Step",{case_id:id,step,instance_id:"irrelevant",score:100});
    equal(sent.status,200);const op=sent.body.operation_id;
    const row=f.tables.CloudGuestOperation.find(r=>r.id===op);
    f.commands.get(row.command_id).success=success;
    equal((await f.api(user,"Poll",{case_id:id,operation_id:op})).body.status,success?"completed":"failed");
    return op;
  };
  const first=await perform(a,ca,"baseline");equal((await f.api(b,"Poll",{case_id:cb,operation_id:first})).status,403);
  for(const step of ["contain","paired","restore","verify"])await perform(a,ca,step);
  await perform(b,cb,"verify",false);await perform(b,cb,"baseline");
  equal(f.sent.filter(x=>x.startsWith("i-2")).length,2);
  for(const [u,id] of [[a,ca],[b,cb]] as const)equal((await f.api(u,"Submit",{case_id:id,timeline:"UTC evidence",decision:"Narrow rule",handoff:u===a?"Recovery proof":""})).status,200);
  equal((await f.api(teacher,"Mark",{case_id:ca,criteria:[]})).status,409);
  equal((await f.api(a,"Submit",{case_id:ca,timeline:"UTC evidence",decision:"Narrow rule",handoff:"Recovery proof",final:true})).status,200);
  equal((await f.api(a,"Step",{case_id:ca,step:"restore"})).status,409);
  equal((await f.api(a,"Submit",{case_id:ca,timeline:"edit",decision:"",handoff:""})).status,409);
  const readyGrade=await f.api(teacher,"Mark",{case_id:ca,criteria:["correlation","impact","reason","handoff"]});
  equal(readyGrade.body.grade.score,100);
  equal((await f.api(a,"Status",{case_id:ca})).body.status,"CREATE_COMPLETE");
  equal((await f.api(a,"Finish",{case_id:ca})).status,200);
  equal((await f.api(a,"Read",{case_id:ca})).body.seat.grade,readyGrade.body.grade);
  equal((await f.api(b,"Status",{case_id:cb})).body.status,"CREATE_COMPLETE");
  equal((await start(f,a,ca)).status,409);
  equal((await f.api(a,"Submit",{case_id:ca,timeline:"changed",decision:"",handoff:""})).status,409);
  equal((await f.api(b,"Finish",{case_id:cb})).status,200);
  equal((await f.api(a,"Mark",{case_id:ca,criteria:[]})).status,403);
  equal((await f.api(teacher,"Mark",{case_id:ca,criteria:["integrity"]})).status,400);
  equal((await f.api(teacher,"Mark",{case_id:ca,criteria:["correlation","impact","reason","handoff","handoff"]})).body.grade.score,100);
  equal((await f.api(teacher,"Mark",{case_id:cb,criteria:["correlation","handoff"]})).body.grade.score,15);
  const end=f.calls();
  const ra=(await f.api(a,"Read",{case_id:ca})).body,rb=(await f.api(b,"Read",{case_id:cb})).body;
  equal([ra.seat.grade.score,rb.seat.grade.score,ra.history.length,rb.history.length],[100,15,5,2]);
  equal(f.calls(),end);
}));

Deno.test("a guest still registering leaves a retryable observation and the same seat can continue",()=>withFixture(async f=>{
  const id=(await open(f,a,1)).body.seat.id;
  await start(f,a,id);
  const original=globalThis.fetch;
  globalThis.fetch=(url,init)=>{
    if (new Headers(init?.headers).get("x-amz-target")?.endsWith(".SendCommand")) {
      return Promise.resolve(Response.json({__type:"InvalidInstanceId",message:"Instances not in a valid state for account"},{status:400}));
    }
    return original(url,init);
  };
  try {
    const response=await f.api(a,"Step",{case_id:id,step:"evidence"});
    equal(response.status,409);
    const history=(await f.api(a,"Read",{case_id:id})).body.history;
    equal(history.length,1);
    equal(history[0].status,"failed");
    equal(history[0].message.includes("wait one minute and retry"),true);
  } finally {globalThis.fetch=original;}
  const retry=await f.api(a,"Step",{case_id:id,step:"evidence"});
  equal(retry.status,200);
  equal((await f.api(a,"Poll",{case_id:id,operation_id:retry.body.operation_id})).body.status,"completed");
}));

Deno.test("sixteen assigned owners can share a class window and retain independent results",()=>withFixture(async f=>{
  const learners=Array.from({length:16},(_,i)=>({id:(i+32).toString(16).padStart(24,"0"),email:"class-"+i+"@example.invalid",role:"user"}));
  f.tables.User.push(...learners);
  const cases=[];
  for (const [i,learner] of learners.entries()) {
    const response=await open(f,learner,i+1);
    equal(response.status,200);
    const id=response.body.seat.id;
    equal((await start(f,learner,id)).status,200);
    cases.push(id);
  }
  const listing=(await f.api(teacher,"List",{view:"instructor"})).body;
  equal([listing.seat_count,listing.cases.length,f.stacks.size],[16,16,32]);
  for (const [i,learner] of learners.entries()) {
    const id=cases[i];
    equal((await f.api(learner,"List")).body.cases.map((row:any)=>row.id),[id]);
    for(const peer of cases.filter(other=>other!==id))equal((await f.api(learner,"Read",{case_id:peer})).status,403);
    equal((await f.api(learner,"Step",{case_id:cases[(i+1)%16],step:"contain"})).status,403);
    const observed=await f.api(learner,"Step",{case_id:id,step:"evidence"});
    equal((await f.api(learner,"Poll",{case_id:id,operation_id:observed.body.operation_id})).body.status,"completed");
    equal((await f.api(learner,"Submit",{case_id:id,timeline:"Case "+i,decision:"",handoff:"",final:true})).status,200);
    const criteria=i%2===0?["correlation"]:[];
    equal((await f.api(teacher,"Mark",{case_id:id,criteria})).body.grade.score,i%2===0?15:0);
  }
  for(const [i,learner] of learners.entries()) {
    equal((await f.api(learner,"Finish",{case_id:cases[i]})).status,200);
    const retained=(await f.api(learner,"Read",{case_id:cases[i]})).body;
    equal([retained.seat.grade.score,retained.seat.submission.timeline,retained.history.length],[i%2===0?15:0,"Case "+i,1]);
  }
  equal([...new Set(f.stacks.values())].filter(s=>s.status==="DELETE_COMPLETE").length,16);
}));

Deno.test("concurrent final submissions preserve exactly one learner worksheet",()=>withFixture(async f=>{
  const id=(await open(f,a,1)).body.seat.id;await start(f,a,id);
  const submit=(timeline:string)=>f.api(a,"Submit",{case_id:id,timeline,decision:"",handoff:"",final:true});
  const results=await Promise.all([submit("first account of events"),submit("second account of events")]);
  equal(results.map(r=>r.status).sort(),[200,409]);
  const accepted=results.find(r=>r.status===200)!.body.submission;
  equal((await f.api(a,"Read",{case_id:id})).body.seat.submission,accepted);
}));

Deno.test("an HTTP error response still demonstrates an open management path",async()=>{
  for(const [managementCode,passed] of [[0,false],[7,true],[28,true],[3,false]] as const){
    const stub='curl() { case "$*" in *8443*) return '+managementCode+' ;; *) echo "Release status: HOLD"; return 0 ;; esac; }';
    const r=await new Deno.Command("bash",{args:["-c",stub+"\n"+guestActions.paired.command],stdout:"piped",stderr:"piped"}).output();
    equal(r.success,passed);
  }
});

Deno.test("expired or unbound attempts cannot perform guest actions, and cleanup keeps its unique scope",()=>withFixture(async f=>{
  const id=(await open(f,a,1)).body.seat.id;await start(f,a,id);
  const row=f.tables.UserLabAssignment[0],s=f.stacks.get(row.capstone_stack_id);
  s.tags.CapstoneOwner=b.id;
  equal((await f.api(a,"Step",{case_id:id,step:"evidence"})).status,409);equal(f.sent,[]);
  s.tags.CapstoneOwner=a.id;s.expires="2000-01-01T00:00:00";
  equal((await f.api(a,"Step",{case_id:id,step:"verify"})).status,409);
  row.capstone_window.expires="2000-01-01T00:00:00Z";const count=f.calls();
  equal((await f.api(a,"Poll",{case_id:id})).status,409);equal(f.calls(),count);
  equal((await f.api(a,"Read",{case_id:id})).status,200);
  equal((await f.api(teacher,"Finish",{case_id:id})).status,200);equal(s.status,"DELETE_COMPLETE");
}));

Deno.test("reservation fails closed for unreviewed weights, wrong account, ambiguous seat or non-learner",()=>withFixture(async f=>{
  equal((await f.api(teacher,"Open",{template_id:"different",user_id:a.id,seat:1,confirm:"OPEN_ONE_WINDOW"})).status,409);
  for (const slot of [0,17,1.5,NaN]) equal((await open(f,a,slot)).status,400);equal((await open(f,teacher,1)).status,400);
  equal((await f.api(a,"Open",{user_id:b.id,seat:2,confirm:"OPEN_ONE_WINDOW"})).status,403);
  f.tables.LabTemplate[0]=structuredClone(f.tables.LabTemplate[0]);
  const criteria=f.tables.LabTemplate[0].lab_content.tasks[0].validation_criteria;
  criteria[0].points=99;equal((await open(f,a,1)).status,409);equal(f.calls(),0);criteria[0].points=15;
  f.setAccount("000000000000");equal((await open(f,a,1)).body.error_code,"AWS_ACCOUNT_MISMATCH");
  equal(f.tables.UserLabAssignment.length,0);equal(f.stacks.size,0);
}));
