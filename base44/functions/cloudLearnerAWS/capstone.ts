import seatTemplate from "./capstoneSeat.json" with { type: "json" };
import { aws, list } from "./awsControl.ts";
import { EC2Client, STSClient, GetCallerIdentityCommand, DescribeImagesCommand, DescribeInstanceTypeOfferingsCommand } from "./awsQuery.ts";
import { EXECUTION_ROLE_ARN } from "./accessConfig.ts";
import { MANAGED_BY, requireAccount } from "./model.ts";

const stackName = "ExtremeICE-SecurityPlus-IR-Seat01";
const appUrl = "http://10.252.0.74:8080/report.txt";
const adminUrl = "http://10.252.0.74:8443/";
export const guestActions = {
  evidence: { role: "Client", command: "cat /opt/securityplus/evidence/firewall.log /opt/securityplus/evidence/application.log" },
  baseline: { role: "Client", command: "set -eu; curl -fsS --max-time 4 " + adminUrl + "; curl -fsS --max-time 4 " + appUrl },
  contain: { role: "Firewall", command: "/opt/securityplus/contain && ip -4 rule show priority 12001" },
  restore: { role: "Server", command: "/opt/securityplus/restore && curl -fsS --max-time 4 http://127.0.0.1:8443/" },
  verify: { role: "Client", command: [
    "set -eu", "cd /opt/securityplus/evidence",
    "if curl -fsS --max-time 4 " + adminUrl + "; then echo 'Management path remains open'; exit 1; fi",
    "actual=$(curl -fsS --max-time 4 " + appUrl + " | sha256sum | cut -d' ' -f1)",
    "test \"$actual\" = \"$(cut -d' ' -f1 approved.sha256)\"",
    "echo 'Management access blocked. Retrieved report matches trusted digest.'",
  ].join("\n") },
} as const;
type Action = keyof typeof guestActions;
export async function capstoneRehearsal(input: any, user: any) {
  if (user.role !== "admin") return Response.json({error:"Instructor access required"}, {status:403});
  const identity = await new STSClient().send(new GetCallerIdentityCommand({}));
  requireAccount(identity.Account);
  const action = input.action;
  if (action === "capstonePreflight" || action === "capstoneStart") {
    const ec2 = new EC2Client();
    const [images, offerings] = await Promise.all([
      ec2.send(new DescribeImagesCommand({ Owners:["137112412989"], Filters:[
        {Name:"name",Values:["al2023-ami-2023.*-kernel-6.1-x86_64"]},
        {Name:"state",Values:["available"]}, {Name:"architecture",Values:["x86_64"]} ] })),
      ec2.send(new DescribeInstanceTypeOfferingsCommand({LocationType:"availability-zone", Filters:[{Name:"instance-type",Values:["t3.micro"]}]})),
    ]);
    const image = (images.Images || []).sort((a:any,b:any)=>String(b.CreationDate).localeCompare(String(a.CreationDate)))[0]?.ImageId;
    const zone = (offerings.Offerings || []).map((o:any)=>o.Location).filter((z:string)=>/^us-east-1[a-f]$/.test(z)).sort()[0];
    if (!image || !zone) throw new Error("No compatible Amazon Linux image or availability zone");
    const body = JSON.stringify(seatTemplate);
    await aws("cloudformation","ValidateTemplate",{TemplateBody:body});
    if (action === "capstonePreflight") return Response.json({image,zone,message:"Account, image, offering and template checked. Live role permissions are checked by AWS at launch."});
    if (input.confirm !== "ONE_CAPSTONE_SEAT" || !/^[a-f0-9]{32}$/.test(input.runToken)) return Response.json({error:"Confirm a single 90-minute rehearsal"}, {status:400});
    const expiry = new Date(Date.now() + 90 * 60000).toISOString().slice(0,19);
    const parameters = { ImageId:image, Zone:zone, RunId:input.runToken, ExpiresAtUtc:expiry };
    const stack = await aws("cloudformation","CreateStack",{StackName:stackName,RoleARN:EXECUTION_ROLE_ARN,TemplateBody:body,
      ClientRequestToken:input.runToken,TimeoutInMinutes:15,OnFailure:"DELETE",
      Parameters:Object.entries(parameters).map(([ParameterKey,ParameterValue])=>({ParameterKey,ParameterValue})),
      Tags:[{Key:"ManagedBy",Value:MANAGED_BY},{Key:"CapstoneOwner",Value:user.id},{Key:"LearnerRunId",Value:input.runToken}]});
    return Response.json({stackId:stack.StackId,expires:expiry+"Z",message:"Creating the three-machine rehearsal seat."});
  }
  const result = await aws("cloudformation","DescribeStacks",{StackName:stackName});
  const stack = list(result.Stacks?.member)[0];
  const tags = Object.fromEntries(list(stack?.Tags?.member).map(t=>[t.Key,t.Value]));
  if (!stack || tags.ManagedBy !== MANAGED_BY || tags.CapstoneOwner !== user.id) return Response.json({error:"No rehearsal owned by this instructor"}, {status:403});
  if (action === "capstoneStatus") return Response.json({stackId:stack.StackId,status:stack.StackStatus,message:stack.StackStatusReason || stack.StackStatus});
  if (input.stackId !== stack.StackId) return Response.json({error:"Refresh the rehearsal before continuing"}, {status:409});
  if (action === "capstoneFinish") {
    await aws("cloudformation","DeleteStack",{StackName:stack.StackId});
    return Response.json({message:"AWS accepted the request to delete this rehearsal stack."});
  }
  const expiry = list(stack.Parameters?.member).find(p=>p.ParameterKey==="ExpiresAtUtc")?.ParameterValue;
  if (stack.StackStatus !== "CREATE_COMPLETE" || !(Date.parse(expiry+"Z") > Date.now())) return Response.json({error:"Seat is not ready or has expired"}, {status:409});
  if (!Object.hasOwn(guestActions,input.step)) return Response.json({error:"Unknown rehearsal step"}, {status:400});
  const step = guestActions[input.step as Action];
  const target = list(stack.Outputs?.member).find(o=>o.OutputKey===step.role+"InstanceId")?.OutputValue;
  if (!target || !/^i-[a-f0-9]+$/.test(target)) throw new Error("Guest role missing from owned stack");
  if (action === "capstoneRun") {
    const result = await aws("ssm","SendCommand",{DocumentName:"AWS-RunShellScript",InstanceIds:[target],Parameters:{commands:["set -e\ntest -f /opt/securityplus/ready\n"+step.command],executionTimeout:["30"]},TimeoutSeconds:30,Comment:"Security+ instructor rehearsal: "+input.step});
    return Response.json({commandId:result.Command.CommandId,message:"Command submitted to "+step.role.toLowerCase()});
  }
  if (action === "capstonePoll" && /^[a-f0-9-]{36}$/.test(input.commandId)) {
    try {
      const r = await aws("ssm","GetCommandInvocation",{InstanceId:target,CommandId:input.commandId});
      return Response.json({status:r.Status,message:String(r.StandardOutputContent || r.StandardErrorContent || r.Status).slice(0,3000)});
    } catch (e) {
      if ((e as Error).name === "InvocationDoesNotExist") return Response.json({status:"Pending",message:"Waiting for the guest agent."});
      throw e;
    }
  }
  return Response.json({error:"Unknown rehearsal action"}, {status:400});
}
