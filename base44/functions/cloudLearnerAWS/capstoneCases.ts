import { ASSIGNMENT_KIND } from "./assignments.ts";
import { aws, list } from "./awsControl.ts";
import { capstoneSeatCount, checkSeatPlan, createSeat, describeSeat, guestActions, guestTarget, matchesSeat, pollStep, seatName, seatReady, sendStep, verifyAccount, type GuestStep } from "./capstone.ts";

const templateId = "6b18c8a02889d6bcf01c76b2";
const assignmentScope = { ...ASSIGNMENT_KIND, lab_id: templateId };
const weights:Record<string,number> = {correlation:15,impact:15,reason:10,blocked:15,available:10,integrity:15,containment:10,handoff:10};
const manual = ["correlation","impact","reason","handoff"];
const invalid = (message:string,status=400) => Object.assign(new Error(message), {name:"CAPSTONE_REQUEST",status});
const now = () => new Date().toISOString();
async function reservations(assignments:any) {
  const since = new Date(Date.now()-90*60000-60000).toISOString();
  const rows = await assignments.filter({...assignmentScope,created_date:{$gte:since}},"created_date",101);
  if (rows.length>=101) throw invalid("Review recent seat reservations before opening another window.",409);
  return rows.filter(activeWindow).sort((a:any,b:any)=>a.created_date.localeCompare(b.created_date) || a.id.localeCompare(b.id));
}
const activeWindow = (row:any) => !!row.capstone_window && Date.parse(row.capstone_window.expires) > Date.now() && !row.capstone_finished_at;
const owner = (row:any,user:any) => row.capstone_window?.owner_id === user.id && row.user_email.toLowerCase() === String(user.email).toLowerCase();
const publicRow = (row:any) => ({id:row.id,seat:row.capstone_window.slot,learner:row.user_email,title:row.capstone_window.title,
  expires:row.capstone_window.expires,opened:row.created_date,started:!!row.capstone_stack_id,finished:row.capstone_finished_at || null,
  grade:row.capstone_grade || null,submission:row.capstone_final_submission || row.capstone_submission || null,submitted:!!row.capstone_final_submission,tasks:row.capstone_window.tasks,pass:row.capstone_window.pass});

function freezeTemplate(t:any) {
  if (!t?.tags?.includes("aws-ir-capstone") || !Array.isArray(t.lab_content?.tasks)) throw invalid("The reviewed capstone is unavailable.",409);
  const tasks=t.lab_content.tasks.map((task:any)=>({id:task.id,title:task.title,instructions:task.instructions,
    criteria:(task.validation_criteria || []).map((c:any)=>({check:c.check,description:c.description,points:c.points}))}));
  const groups=[["correlation","impact"],["reason","blocked","available"],["integrity","containment","handoff"]];
  const validTaskWeights=tasks.every((task:any,i:number)=>{
    const checks=task.criteria.map((c:any)=>c.check);
    const total=task.criteria.reduce((sum:number,c:any)=>sum+c.points,0);
    const authored=t.lab_content.tasks[i].points;
    return groups[i]?.length===checks.length && groups[i].every(key=>checks.includes(key)) && (authored==null || authored===total);
  });
  const criteria=tasks.flatMap((task:any)=>task.criteria);
  if (tasks.map((task:any)=>task.id).join(",")!=="timeline,contain,recover" || !validTaskWeights || criteria.length!==8 ||
      new Set(criteria.map((c:any)=>c.check)).size!==8 || criteria.some((c:any)=>weights[c.check]!==c.points) ||
      !Number.isFinite(t.passing_score) || t.passing_score<0 || t.passing_score>100) throw invalid("Review the changed rubric before opening seats.",409);
  return {title:t.title,tasks,pass:t.passing_score};
}

async function ownedStack(row:any) {
  const stack=await describeSeat(row.capstone_stack_id || seatName(row.capstone_window.slot));
  if (!stack) return null;
  if (!matchesSeat(stack,row.capstone_window.owner_id,row.id) || (row.capstone_stack_id && stack.StackId!==row.capstone_stack_id)) {
    throw invalid("This seat number is occupied by another attempt.",409);
  }
  return stack;
}

function publicOp(op:any) {
  return {id:op.id,step:op.binding,status:op.status,at:op.created_date,message:op.result?.message || ""};
}

export function markCapstone(row:any,ops:any[],selected:unknown,reviewer:string) {
  const submitted=row.capstone_final_submission || row.capstone_submission;
  if (!submitted) throw invalid("A written submission is required before marking.",409);
  if (!Array.isArray(selected) || selected.some(key=>!manual.includes(key))) throw invalid("Choose written rubric criteria only.");
  const awarded=new Set(selected.filter(key=>submitted[key==="correlation" || key==="impact" ? "timeline" : key==="reason" ? "decision" : "handoff"]?.trim()));
  const cutoff=row.capstone_final_submission?.submitted_at || row.capstone_finished_at || row.capstone_window.expires;
  const observed=ops.filter(o=>o.status==="completed" && o.result?.success===true &&
    o.result?.stack===row.capstone_stack_id && Date.parse(o.created_date)<=Date.parse(cutoff));
  function chain(...steps:string[]) {
    const ids:string[]=[];
    let last="";
    for (const step of steps) {
      const next=observed.filter(o=>o.binding===step && o.created_date >= last).sort((a,b)=>a.created_date.localeCompare(b.created_date))[0];
      if (!next) return [];
      ids.push(next.id);
      last=next.created_date;
    }
    return ids;
  }
  const beforeAfter=chain("baseline","contain","paired");
  const available=chain("contain","paired");
  const recovery=chain("contain","restore","verify");
  if (beforeAfter.length) awarded.add("blocked");
  if (available.length) awarded.add("available");
  if (recovery.length) {awarded.add("integrity");awarded.add("containment");}
  const criteria=row.capstone_window.tasks.flatMap((t:any)=>t.criteria.map((c:any)=>({...c,task:t.id,earned:awarded.has(c.check)?c.points:0})));
  const score=criteria.reduce((n:number,c:any)=>n+c.earned,0);
  return {score,possible:100,passed:score>=row.capstone_window.pass,criteria,submission:submitted,
    evidence_ids:[...new Set([...beforeAfter,...available,...recovery])],marked_at:now(),marked_by:reviewer};
}

export async function capstoneCases(input:any,user:any,b:any) {
  const db=b.asServiceRole.entities;
  const assignments=db.UserLabAssignment, operations=db.CloudGuestOperation;
  const action=input.action;
  const admin=user.role==="admin";
  if (action==="capstoneCaseList") {
    const staff=input.view==="instructor";
    if (staff && !admin) throw invalid("Instructor access required.",403);
    const rows=await assignments.filter(staff ? assignmentScope : {...assignmentScope,user_email:user.email},"-created_date",100);
    return {template_id:templateId,seat_count:capstoneSeatCount,cases:rows.filter((r:any)=>r.capstone_window && (staff || owner(r,user))).map(publicRow)};
  }
  if (action==="capstoneCaseOpen") {
    if (!admin) throw invalid("Instructor access required.",403);
    if (input.template_id!==templateId) throw invalid("Open the saved Security+ rehearsal template before assigning seats.",409);
    if (!Number.isInteger(input.seat) || input.seat<1 || input.seat>capstoneSeatCount || input.confirm!=="OPEN_ONE_WINDOW") throw invalid(`Choose a rehearsal seat from 1 to ${capstoneSeatCount}.`);
    const learner=(await db.User.filter({id:input.user_id}))[0];
    if (learner?.role!=="user" || !learner.email) throw invalid("Select an existing learner.");
    const active=await reservations(assignments);
    const same=active.find((r:any)=>owner(r,learner) && r.capstone_window.slot===input.seat);
    if (same) return {seat:publicRow(same)};
    if (active.some((r:any)=>owner(r,learner) || r.capstone_window.slot===input.seat)) throw invalid("This learner or seat already has an open reservation.",409);
    const lab=freezeTemplate((await db.LabTemplate.filter({id:templateId}))[0]);
    await verifyAccount();
    if (await describeSeat(seatName(input.seat))) throw invalid("AWS is still using this seat number.",409);
    const plan=await checkSeatPlan();
    const window={...lab,...plan,slot:input.seat,owner_id:learner.id,expires:new Date(Date.now()+90*60000).toISOString()};
    const row=await assignments.create({...assignmentScope,user_email:learner.email,capstone_window:window});
    if (row.capstone_window?.owner_id!==learner.id) throw invalid("The assignment schema could not retain the seat reservation.",409);
    return {seat:publicRow(row)};
  }
  if (typeof input.case_id!=="string" || !/^[a-f0-9]{16,32}$/.test(input.case_id)) throw invalid("Select a capstone seat.");
  const row=(await assignments.filter({...assignmentScope,id:input.case_id}))[0];
  if (!row?.capstone_window || (!admin && !owner(row,user))) throw invalid("Capstone seat access denied.",403);
  const history=()=>operations.filter({run_id:row.id,owner_user_id:row.capstone_window.owner_id},"-created_date",200);
  if (action==="capstoneCaseRead") return {seat:publicRow(row),history:(await history()).map(publicOp)};
  if (action==="capstoneCaseMark") {
    if (!admin) throw invalid("Instructor access required.",403);
    if (activeWindow(row) && !row.capstone_final_submission) throw invalid("The learner can submit the final worksheet, or you can mark a saved worksheet after the window closes.",409);
    const grade=markCapstone(row,await history(),input.criteria,user.id);
    await assignments.update(row.id,{capstone_grade:grade});
    return {grade};
  }
  const isOwner=owner(row,user);
  if (!isOwner && !(admin && ["capstoneCaseStatus","capstoneCaseFinish"].includes(action))) throw invalid("Only the assigned learner can perform this action.",403);
  if (row.capstone_final_submission && ["capstoneCaseSubmit","capstoneCaseStep","capstoneCaseStart"].includes(action)) throw invalid("The final worksheet has been submitted.",409);
  if (action==="capstoneCaseSubmit") {
    if (!activeWindow(row) || !row.capstone_stack_id) throw invalid("The seat is closed or has not started.",409);
    const fields:Record<string,string>={};
    for (const key of ["timeline","decision","handoff"]) {
      if (typeof input[key]!=="string" || input[key].length>4000) throw invalid("Each response must be text of at most 4,000 characters.");
      fields[key]=input[key].trim();
    }
    if (!Object.values(fields).some(Boolean)) throw invalid("Enter at least one response.");
    const submission={...fields,submitted_at:now(),author:user.id};
    const result=await assignments.updateMany(
      {...assignmentScope,id:row.id,user_email:row.user_email,capstone_finished_at:null,capstone_final_submission:null},
      {$set:input.final===true ? {capstone_final_submission:submission} : {capstone_submission:submission}},
    );
    if (result.updated!==1) throw invalid("The worksheet was already submitted or the seat closed. Refresh to see the retained work.",409);
    return {submission};
  }
  if (!["capstoneCaseStart","capstoneCaseStatus","capstoneCaseFinish","capstoneCaseStep","capstoneCasePoll"].includes(action)) throw invalid("Unknown capstone action.");
  if (!["capstoneCaseStatus","capstoneCaseFinish"].includes(action) && !activeWindow(row)) throw invalid("This seat window has ended.",409);
  await verifyAccount();
  if (action==="capstoneCaseFinish") {
    if (!row.capstone_finished_at) await assignments.update(row.id,{capstone_finished_at:now()});
    const candidate=await describeSeat(row.capstone_stack_id || seatName(row.capstone_window.slot));
    if (!candidate) return {status:"RELEASED"};
    if (!matchesSeat(candidate,row.capstone_window.owner_id,row.id)) {
      if (!row.capstone_stack_id) return {status:"RELEASED"};
      throw invalid("The AWS owner binding changed. Contact the instructor.",409);
    }
    if (!["DELETE_COMPLETE","DELETE_IN_PROGRESS"].includes(candidate.StackStatus)) await aws("cloudformation","DeleteStack",{StackName:candidate.StackId});
    return {status:candidate.StackStatus==="DELETE_COMPLETE"?"RELEASED":"DELETE_IN_PROGRESS"};
  }
  const stack=await ownedStack(row);
  if (action==="capstoneCaseStart") {
    if (input.confirm!=="START_ONE_SEAT") throw invalid("Confirm the AWS seat launch.");
    if (!stack && row.capstone_stack_id) throw invalid("This attempt has already used its AWS seat.",409);
    if (!stack && Date.parse(row.capstone_window.expires)-Date.now()<5*60000) throw invalid("Less than five minutes remain to start this seat.",409);
    if (!stack) {
      const active=await reservations(assignments);
      const first=active.find((a:any)=>a.capstone_window.slot===row.capstone_window.slot || a.capstone_window.owner_id===user.id);
      if (first?.id!==row.id) throw invalid("This reservation was closed or the seat was reserved earlier.",409);
    }
    const id=stack?.StackId || await createSeat(row.capstone_window.slot,user.id,row.id,row.capstone_window.expires,row.capstone_window);
    const latest=(await assignments.filter({...assignmentScope,id:row.id}))[0];
    if (!latest || !activeWindow(latest)) {
      if (!stack || !["DELETE_COMPLETE","DELETE_IN_PROGRESS"].includes(stack.StackStatus)) await aws("cloudformation","DeleteStack",{StackName:id});
      throw invalid("The reservation closed during launch. AWS cleanup was requested.",409);
    }
    if (!latest.capstone_stack_id) await assignments.update(row.id,{capstone_stack_id:id});
    return {status:stack?.StackStatus || "CREATE_IN_PROGRESS"};
  }
  if (action==="capstoneCaseStatus") return {status:stack?.StackStatus || (row.capstone_stack_id?"ABSENT":"NOT_STARTED")};
  if (!row.capstone_stack_id || !seatReady(stack)) throw invalid("The AWS seat is still preparing or has ended.",409);
  if (action==="capstoneCaseStep") {
    if (!Object.hasOwn(guestActions,input.step)) throw invalid("Unknown capstone step.");
    const step=input.step as GuestStep, target=guestTarget(stack,step);
    const op=await operations.create({run_id:row.id,owner_user_id:user.id,kind:"validate",binding:step,status:"pending",
      expires_at:row.capstone_window.expires,result:{stack:stack.StackId,target}});
    try {
      const command=await sendStep(target,step);
      await operations.update(op.id,{command_id:command});
    } catch (err) {
      if (err instanceof Error && err.name==="InvalidInstanceId") {
        const message="AWS could not reach this seat's guest. If the seat just started, wait one minute and retry this step. If it continues, contact your instructor.";
        await operations.update(op.id,{status:"failed",error_code:"GUEST_UNAVAILABLE",result:{stack:stack.StackId,target,success:false,message}});
        throw invalid(message,409);
      }
      await operations.update(op.id,{status:"failed",error_code:"DISPATCH_FAILED"});
      throw err;
    }
    return {operation_id:op.id,status:"pending"};
  }
  const op=(await operations.filter({id:input.operation_id,run_id:row.id,owner_user_id:user.id}))[0];
  if (!op || op.result?.stack!==stack.StackId || !Object.hasOwn(guestActions,op.binding) ||
      op.result.target!==guestTarget(stack,op.binding as GuestStep)) throw invalid("Guest observation access denied.",403);
  if (op.status!=="pending" || !op.command_id) return publicOp(op);
  const polled=await pollStep(op.result.target,op.command_id);
  if (["Pending","Delayed","InProgress"].includes(polled.status)) return publicOp(op);
  const result={...op.result,success:polled.success,message:polled.message};
  const saved=await operations.update(op.id,{status:polled.success?"completed":"failed",result});
  return publicOp(saved);
}
