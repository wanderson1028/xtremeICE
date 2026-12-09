import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { normalizeTasks, validateLabContent } from "../src/lib/taskModel.js";

const load = name => JSON.parse(fs.readFileSync(new URL(name, import.meta.url), "utf8"));
const lab = load("../src/lib/securityPlusCapstone.json");
const seat = load("../base44/functions/cloudLearnerAWS/capstoneSeat.json");
const access = load("../docs/security-plus-ir-expiry-role.json");
const r = seat.Resources;
const bootstrap = name => r[name].Properties.UserData["Fn::Base64"];

test("the editable capstone passes the Lab Builder validator with 100 rubric points", () => {
  const tasks = normalizeTasks(lab.lab_content.tasks);
  assert.deepEqual(validateLabContent({...lab.lab_content,tasks}).errors, []);
  assert.equal(tasks.reduce((sum,t)=>sum+t.points,0),100);
  for (const task of tasks) assert.equal(task.validation_criteria.reduce((s,c)=>s+c.points,0),task.points);
});

test("one seat has three private roles and reciprocal routes through the firewall", () => {
  const machines = Object.values(r).filter(x=>x.Type==="AWS::EC2::Instance");
  assert.equal(machines.length,3);
  assert.equal(new Set(machines.map(x=>x.Properties.SubnetId.Ref)).size,3);
  for(const vm of machines) {
    assert.equal(r[vm.Properties.SubnetId.Ref].Properties.MapPublicIpOnLaunch,false);
    assert.equal(vm.Properties.BlockDeviceMappings[0].Ebs.Encrypted,true);
    assert.equal(vm.Properties.InstanceType,"t3.micro");
    assert.equal(vm.Properties.MetadataOptions.HttpTokens,"required");
  }
  for(const [side,other] of [["Client","Server"],["Server","Client"]]) {
    assert.equal(r[side+"ViaFirewall"].Properties.InstanceId.Ref,"Firewall");
    assert.equal(r[side+"ViaFirewall"].Properties.DestinationCidrBlock,r[other+"Subnet"].Properties.CidrBlock);
    assert.equal(r[side+"Binding"].Properties.SubnetId.Ref,side+"Subnet");
  }
  assert.equal(r.Firewall.Properties.SourceDestCheck,false);
  assert.doesNotMatch(JSON.stringify(r),/InternetGateway|NatGateway|"0\.0\.0\.0\/0"/);
});

test("expiry exists before billable infrastructure and targets the unique stack id", () => {
  assert.equal(r.Vpc.DependsOn,"ExpireSeat");
  assert.equal(r.ExpireSeat.Properties.Target.Input["Fn::Sub"],'{"StackName":"${AWS::StackId}"}');
  const scopes = access.Resources.ExpiryRole.Properties.Policies[0].PolicyDocument.Statement[0];
  assert.equal(scopes.Action,"cloudformation:DeleteStack");
  assert.equal(scopes.Resource.length,2);
  assert.ok(scopes.Resource.every(x=>/stack\/ExtremeICE-SecurityPlus-IR-Seat0[12]\/\*$/.test(x)));
});

test("guest scripts parse and recovery restores the client evidence digest", t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"ir-fixture-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(dir,"lab");
  for(const n of ["Client","Firewall","Server"]) execFileSync("bash",["-n"],{input:bootstrap(n)});
  // Run the actual fixture-writing sections without systemd, shutdown or network administration.
  for(const n of ["Client","Server"]) {
    const script=bootstrap(n).split("\n").slice(3).join("\n").split("cat > /etc/systemd/")[0]
      .split("systemctl enable --now amazon-ssm-agent")[0].replaceAll("/opt/securityplus",root);
    execFileSync("bash",["-eu"],{input:script});
  }
  const digest=()=>createHash("sha256").update(fs.readFileSync(path.join(root,"public/report.txt"))).digest("hex");
  const expected=fs.readFileSync(path.join(root,"evidence/approved.sha256"),"utf8").split(" ")[0];
  assert.notEqual(digest(),expected);
  for(let i=0;i<2;i++) {
    execFileSync("bash",[path.join(root,"restore")]);
    assert.equal(digest(),expected);
  }
  for(const name of ["firewall","application"])
    assert.match(fs.readFileSync(path.join(root,"evidence",name+".log"),"utf8"),/10\.252\.0\.10:51236/);
});
