import seatTemplate from "./capstoneSeat.json" with { type: "json" };
import { aws, list } from "./awsControl.ts";
import { EC2Client, STSClient, GetCallerIdentityCommand, DescribeImagesCommand, DescribeInstanceTypeOfferingsCommand } from "./awsQuery.ts";
import { EXECUTION_ROLE_ARN } from "./accessConfig.ts";
import { MANAGED_BY, requireAccount } from "./model.ts";

const appUrl = "http://10.252.0.74:8080/report.txt";
const adminUrl = "http://10.252.0.74:8443/";
const blockedManagement = [
  "probe=0",
  "curl -sS --max-time 4 -o /dev/null " + adminUrl + " 2>/dev/null || probe=$?",
  "case \"$probe\" in 0) echo 'Management returned an HTTP response; the path remains open.'; exit 1 ;; 7|28) echo 'Management connection blocked.' ;; *) echo \"Unexpected management probe error $probe.\"; exit 1 ;; esac",
].join("\n");

export const guestActions = {
  evidence: { role: "Client", command: "cat /opt/securityplus/evidence/firewall.log /opt/securityplus/evidence/application.log" },
  baseline: { role: "Client", command: "set -eu; curl -fsS --max-time 4 " + adminUrl + "; curl -fsS --max-time 4 " + appUrl },
  contain: { role: "Firewall", command: "/opt/securityplus/contain && ip -4 rule show priority 12001" },
  paired: { role: "Client", command: [
    "set -eu",
    blockedManagement,
    "curl -fsS --max-time 4 " + appUrl,
    "echo 'Management blocked; employee report reachable.'",
  ].join("\n") },
  restore: { role: "Server", command: "/opt/securityplus/restore && curl -fsS --max-time 4 http://127.0.0.1:8443/" },
  verify: { role: "Client", command: [
    "set -eu", "cd /opt/securityplus/evidence",
    blockedManagement,
    "actual=$(curl -fsS --max-time 4 " + appUrl + " | sha256sum | cut -d' ' -f1)",
    "expected=$(cut -d' ' -f1 approved.sha256)",
    "echo \"Retrieved SHA-256: $actual\"",
    "if [ \"$actual\" != \"$expected\" ]; then echo 'Report digest does not match the trusted baseline.'; exit 1; fi",
    "echo 'Management access blocked. Retrieved report matches trusted digest.'",
  ].join("\n") },
} as const;

export type GuestStep = keyof typeof guestActions;
export const capstoneSeatCount = 16;
export function seatName(slot: number) {
  if (!Number.isInteger(slot) || slot < 1 || slot > capstoneSeatCount) throw new Error("Invalid capstone seat number.");
  return "ExtremeICE-SecurityPlus-IR-Seat" + String(slot).padStart(2, "0");
}
const templateBody = JSON.stringify(seatTemplate);

export async function verifyAccount() {
  const identity = await new STSClient().send(new GetCallerIdentityCommand({}));
  requireAccount(identity.Account);
}

export async function checkSeatPlan() {
  const ec2 = new EC2Client();
  const [images, offerings] = await Promise.all([
    ec2.send(new DescribeImagesCommand({ Owners: ["137112412989"], Filters: [
      { Name: "name", Values: ["al2023-ami-2023.*-kernel-6.1-x86_64"] },
      { Name: "state", Values: ["available"] }, { Name: "architecture", Values: ["x86_64"] },
    ] })),
    ec2.send(new DescribeInstanceTypeOfferingsCommand({ LocationType: "availability-zone",
      Filters: [{ Name: "instance-type", Values: ["t3.micro"] }] })),
  ]);
  const image = (images.Images || []).sort((a:any,b:any) => String(b.CreationDate).localeCompare(String(a.CreationDate)))[0]?.ImageId;
  const zone = (offerings.Offerings || []).map((o:any) => o.Location).filter((z:string) => /^us-east-1[a-f]$/.test(z)).sort()[0];
  if (!image || !zone) throw new Error("No compatible Amazon Linux image or availability zone.");
  await aws("cloudformation", "ValidateTemplate", { TemplateBody: templateBody });
  return { image, zone };
}

export async function createSeat(slot:number, owner:string, run:string, expires:string, plan:{image:string,zone:string}) {
  const params = { ImageId:plan.image, Zone:plan.zone, RunId:run, ExpiresAtUtc:expires.slice(0,19) };
  const result = await aws("cloudformation","CreateStack",{
    StackName:seatName(slot), RoleARN:EXECUTION_ROLE_ARN, TemplateBody:templateBody, ClientRequestToken:run,
    TimeoutInMinutes:15, OnFailure:"DELETE",
    Parameters:Object.entries(params).map(([ParameterKey,ParameterValue])=>({ParameterKey,ParameterValue})),
    Tags:[{Key:"ManagedBy",Value:MANAGED_BY},{Key:"CapstoneOwner",Value:owner},{Key:"LearnerRunId",Value:run}],
  });
  return result.StackId as string;
}

export async function describeSeat(id:string) {
  try {
    const result = await aws("cloudformation","DescribeStacks",{StackName:id});
    return list(result.Stacks?.member)[0] || null;
  } catch (error) {
    if (error instanceof Error && error.name === "ValidationError" && /does not exist/i.test(error.message)) return null;
    throw error;
  }
}
export function matchesSeat(stack:any, owner:string, run?:string) {
  const tags=Object.fromEntries(list(stack?.Tags?.member).map(t => [t.Key,t.Value]));
  return !!stack && tags.ManagedBy === MANAGED_BY && tags.CapstoneOwner === owner && (!run || tags.LearnerRunId === run);
}
export function seatReady(stack:any) {
  const expiry=list(stack?.Parameters?.member).find(p => p.ParameterKey === "ExpiresAtUtc")?.ParameterValue;
  return stack?.StackStatus === "CREATE_COMPLETE" && Date.parse(expiry + "Z") > Date.now();
}
export function guestTarget(stack:any, step:GuestStep):string {
  const target=list(stack.Outputs?.member).find(o=>o.OutputKey === guestActions[step].role + "InstanceId")?.OutputValue;
  if (!target || !/^i-[a-f0-9]+$/.test(target)) throw new Error("Guest role missing from owned stack.");
  return target;
}
export async function sendStep(target:string, step:GuestStep) {
  const result=await aws("ssm","SendCommand",{ DocumentName:"AWS-RunShellScript", InstanceIds:[target],
    Parameters:{ commands:["set -e\ntest -f /opt/securityplus/ready\n" + guestActions[step].command], executionTimeout:["30"] },
    TimeoutSeconds:30, Comment:"Security+ capstone: " + step });
  return result.Command.CommandId as string;
}
export async function pollStep(target:string, commandId:string) {
  try {
    const r=await aws("ssm","GetCommandInvocation",{InstanceId:target,CommandId:commandId});
    return {status:r.Status,success:r.Status === "Success" && Number(r.ResponseCode) === 0,
      message:String(r.StandardOutputContent || r.StandardErrorContent || r.Status).slice(0,3000)};
  } catch (error) {
    if (error instanceof Error && error.name === "InvocationDoesNotExist") return {status:"Pending",success:false,message:"Waiting for the guest agent."};
    throw error;
  }
}

export async function capstoneRehearsal(input:any,user:any) {
  if (user.role !== "admin") return Response.json({error:"Instructor access required"},{status:403});
  await verifyAccount();
  const action=input.action;
  if (action === "capstonePreflight" || action === "capstoneStart") {
    const plan=await checkSeatPlan();
    if (action === "capstonePreflight") return Response.json({...plan,message:"Account, image, offering and template checked. Live role permissions are checked by AWS at launch."});
    if (input.confirm !== "ONE_CAPSTONE_SEAT" || typeof input.runToken !== "string" || !/^[a-f0-9]{32}$/.test(input.runToken)) return Response.json({error:"Confirm a single 90-minute rehearsal"},{status:400});
    const expires=new Date(Date.now()+90*60000).toISOString();
    const stackId=await createSeat(1,user.id,input.runToken,expires,plan);
    return Response.json({stackId,expires,message:"Creating the three-machine rehearsal seat."});
  }
  const stack=await describeSeat(seatName(1));
  if (!stack && action === "capstoneStatus") return Response.json({status:"ABSENT",stackId:"",message:"No active instructor rehearsal."});
  if (!matchesSeat(stack,user.id)) return Response.json({error:"No rehearsal owned by this instructor"},{status:403});
  if (action === "capstoneStatus") return Response.json({stackId:stack.StackId,status:stack.StackStatus,message:stack.StackStatusReason || stack.StackStatus});
  if (input.stackId !== stack.StackId) return Response.json({error:"Refresh the rehearsal before continuing"},{status:409});
  if (action === "capstoneFinish") {
    await aws("cloudformation","DeleteStack",{StackName:stack.StackId});
    return Response.json({message:"AWS accepted the request to delete this rehearsal stack."});
  }
  if (!seatReady(stack)) return Response.json({error:"Seat is not ready or has expired"},{status:409});
  if (!Object.hasOwn(guestActions,input.step)) return Response.json({error:"Unknown rehearsal step"},{status:400});
  const step=input.step as GuestStep, target=guestTarget(stack,step);
  if (action === "capstoneRun") return Response.json({commandId:await sendStep(target,step),message:"Command submitted to "+guestActions[step].role.toLowerCase()});
  if (action === "capstonePoll" && /^[a-f0-9-]{36}$/.test(input.commandId)) return Response.json(await pollStep(target,input.commandId));
  return Response.json({error:"Unknown rehearsal action"},{status:400});
}
