import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { version } from "./ai-core.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), "ai-core-consumer-"));
try {
  const options = { cwd, encoding: /** @type {const} */ ("utf8") };
  const [artifact] = JSON.parse(
    execFileSync("npm", ["pack", join(root, "dist/ai-core"), "--offline", "--ignore-scripts", "--json"], options),
  );
  const manifest = JSON.parse(readFileSync(join(root, "dist/ai-core/package.json"), "utf8"));
  assert.equal(artifact.name, "pandaforce-community-core");
  assert.equal(artifact.version, version);
  assert.equal(manifest.private, true);
  assert.equal(manifest.publishConfig, undefined);
  const files = [
    "attachments/input",
    "attachments/materials",
    "attachments/upload",
    "browser",
    "context/budget",
    "context/evidence",
    "conversation/continuity",
    "conversation/events",
    "conversation/history",
    "conversation/replay",
    "conversation/timeline",
    "harness/answer-evidence",
    "harness/control",
    "harness/dialogue-plan",
    "harness/document",
    "harness/events",
    "harness/execution",
    "harness/memory-turn",
    "harness/model/body",
    "harness/model/capabilities",
    "harness/model/decoder",
    "harness/model/framing",
    "harness/model/receipt",
    "harness/model/request",
    "harness/model/responses",
    "harness/progress",
    "harness/recall",
    "harness/reply-text",
    "harness/steering",
    "harness/stream",
    "index",
    "internal/utf8",
    "memory/candidates",
    "memory/consolidation",
    "memory/matcher",
    "memory/organization",
    "memory/priority",
    "memory/scope",
    "memory/topics",
    "persona/expression",
    "persona/rules",
    "usage/contracts",
  ].flatMap((name) => [name + ".js", name + ".d.ts"]);
  assert.deepEqual(artifact.files.map((file) => file.path).sort(), [...files, "package.json"].sort());
  writeFileSync(join(cwd, "package.json"), '{"type":"module","private":true}');
  execFileSync(
    "npm",
    ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund", "./" + artifact.filename],
    options,
  );
  copyFileSync(join(root, "tests/fixtures/ai-core.json"), join(cwd, "fixtures.json"));
  writeFileSync(
    join(cwd, "consumer.ts"),
    `
    import { personaInstructions, resolveContextBudget, evaluatePromptBudget, type ProviderUsageReceipt } from "pandaforce-community-core";
    import {buildHandoff, appendReplyDelta, groupMemoryTopics, rankMemories, createEvidencePrompt, runMemoryTurn, deliverSteering} from "pandaforce-community-core";
    import {orderedPromptParts, materialTextPage, recordProgress, replayMessages, projectTimeline, type TimelineTypes} from "pandaforce-community-core";
    import {memoryCandidates,memoryQuery,sendModelRequest,modelDecoder} from "pandaforce-community-core";
    import {projectTimeline as browserTimeline} from "pandaforce-community-core/browser";
    if(browserTimeline!==projectTimeline) throw Error("entry mismatch");
    const request={body:"{}"};
    if(memoryQuery({query:"tea"}).view!=="search"||memoryCandidates("tea",'{"candidates":[]}',{minimumQuote:1,safe:()=>true,normalize:s=>s})?.length!==0)throw Error("memory");
    for(const protocol of ["responses","chat-completions"] as const){
      const chat=protocol==="chat-completions";
      const result=await sendModelRequest({protocol,body:request.body,signal:new AbortController().signal},async(path)=>{
        if(path!==(chat?"/chat/completions":"/responses"))throw Error("route");
        return Response.json(chat?{id:"x",choices:[{index:0,message:{role:"assistant",content:"ok"},finish_reason:"stop"}],usage:{prompt_tokens:2,completion_tokens:1}}:
          {id:"x",status:"completed",output:[{type:"message",role:"assistant",status:"completed",content:[{type:"output_text",text:"ok"}]}],usage:{input_tokens:2,output_tokens:1}});
      });
      if(!result.ok)throw Error("model");
      let text="";
      const decoder=modelDecoder(protocol,result.streaming,chunk=>{text+=chunk});
      decoder.push(new Uint8Array(await result.response.arrayBuffer()));
      const end=decoder.finish();
      if(!end.deliverable || text!=="ok" || end.receipt.inputTokens!==2 || end.receipt.outputTokens!==1)throw Error("receipt");
    }
    import fixtures from "./fixtures.json" with { type: "json" };
    const budget = resolveContextBudget({model: {contextTokens: 8192}});
    const history=buildHandoff([{type:"text",seq:1,messageId:"a",text:"你好"}],{afterSeq:0,exclude:[],earlierHistoryOmitted:false},s=>s,()=>null);
    if(history.messages[0]?.content!=="你好")throw Error("history");
    const buffer={pending:""};
    await appendReplyDelta(buffer,{type:"text",text:"ok"},{flush:async()=>{},schedule:()=>{},newId:()=>"a"});
    if(buffer.pending!=="ok")throw Error("stream");
    const facts=rankMemories([{id:"a",key:"k",value:"v"}],1);
    if(groupMemoryTopics(facts,s=>s).total!==1)throw Error("topics");
    const evidence=createEvidencePrompt({instructions:"",envelope:"",visualNote:"",userImages:[],budget});
    if(!evidence.append("Fact","v",["a"],512))throw Error("prompt");
    if(typeof runMemoryTurn!=="function" || typeof deliverSteering!=="function")throw Error("harness");
    const parts=orderedPromptParts({text:"question",attachments:[{kind:"file"}],visualEvidence:["figure"]});
    if(parts.map(p=>p.type).join()!=="text,file,evidence" || materialTextPage("🌸",1)!==null)throw Error("attachments");
    const progress=recordProgress<TimelineTypes>({id:"r",runtimeId:"private",model:null},{type:"progress",activity:{},status:"running",id:"tool"},undefined,0,1,()=>"step");
    const messages=replayMessages<TimelineTypes>(progress!.events,{partial:false,commentary:()=>({}),corrupt:()=>Error("corrupt")});
    const timeline=projectTimeline<TimelineTypes,string>(messages,{id:"r",createdAt:1,updatedAt:2,status:"cancelled"},item=>item.kind);
    if(timeline[0].items[0].status!=="interrupted")throw Error("timeline");
    // @ts-expect-error Prompt estimates cannot be used as provider receipts.
    const estimate: ProviderUsageReceipt = evaluatePromptBudget(budget, "中文");
    // @ts-expect-error Resident occupancy cannot be used as a receipt.
    const observed: ProviderUsageReceipt = budget;
    if (personaInstructions({ role: "A", traits: "", voice: "" }, "Style: ") !== 'Style: {"role":"A","traits":"","voice":""}') throw Error("persona");
    for (const row of fixtures.budgets) {
      const actual = resolveContextBudget(row.input as Parameters<typeof resolveContextBudget>[0]);
      const result = evaluatePromptBudget(actual, row.text.repeat(row.repeat), row.images);
      if (JSON.stringify([actual,result]) !== JSON.stringify([row.budget,row.evaluation])) throw Error(row.name);
    }
  `,
  );
  execFileSync(
    process.execPath,
    [
      join(root, "node_modules/typescript/bin/tsc"),
      "--strict",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "--resolveJsonModule",
      "consumer.ts",
    ],
    { cwd, stdio: "inherit" },
  );
  execFileSync(process.execPath, ["consumer.js"], { cwd, stdio: "inherit" });
  console.log(artifact.filename, artifact.integrity);
} catch (error) {
  rmSync(join(root, "dist/ai-core"), { recursive: true, force: true });
  throw error;
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
