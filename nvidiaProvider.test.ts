import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestNvidiaJson, parseNvidiaJson, synthesizeNvidiaSpeech, type JsonSchema } from './nvidiaProvider.ts';
const schema: JsonSchema = { type: 'object', properties: { meals: {type:'integer'} }, required: ['meals'] };
test('strict JSON and fences; rejects malformed/incomplete/non-integer output', () => {
  assert.equal(parseNvidiaJson('```json\n{"meals":12}\n```',schema),'{"meals":12}');
  for (const bad of ['{}','{"meals":"12"}','{"meals":1.5}','not JSON','[]']) assert.throws(()=>parseNvidiaJson(bad,schema));
});
test('NVIDIA API calls preserve JSON, image and speech contracts; graceful failures', async () => {
  const prior=process.env.NVIDIA_API_KEY, realFetch=global.fetch;
  try {
    delete process.env.NVIDIA_API_KEY;
    await assert.rejects(requestNvidiaJson({system:'test',prompt:'test',schema}),/not configured/);
    process.env.NVIDIA_API_KEY='mock-key-not-a-secret';
    global.fetch=async (input,init)=>{
      assert.equal(String(input),'https://integrate.api.nvidia.com/v1/chat/completions');
      const opts=init!;assert.equal(new Headers(opts.headers).get('Authorization'),'Bearer mock-key-not-a-secret');
      const body=JSON.parse(String(opts.body));
      assert.equal(body.stream,false);
      if (typeof body.messages[1].content === 'string') assert.equal(body.model,'nvidia/nemotron-3.5-lightning-30b-a3b');
      else { assert.equal(body.model,'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'); assert.equal(body.messages[1].content[1].image_url.url,'data:image/png;base64,AAAA'); }
      return Response.json({choices:[{message:{content:'{"meals":12}'},finish_reason:'stop'}]});
    };
    assert.equal(await requestNvidiaJson({system:'test',prompt:'test',schema}),'{"meals":12}');
    assert.equal(await requestNvidiaJson({system:'test',prompt:'test',schema,image:{mimeType:'image/png',base64:'AAAA'}}),'{"meals":12}');
    await assert.rejects(requestNvidiaJson({system:'test',prompt:'test',schema,image:{mimeType:'application/pdf',base64:'AAAA'}}),/valid PNG/);
    global.fetch=async()=>new Response('sensitive body must not leak',{status:429});
    await assert.rejects(requestNvidiaJson({system:'test',prompt:'test',schema}),/rate limit/);
    global.fetch=async()=>Response.json({choices:[{message:{content:'{}'}}]});
    await assert.rejects(requestNvidiaJson({system:'test',prompt:'test',schema}),/required fields/);
    await assert.rejects(synthesizeNvidiaSpeech('test','kn'),/browser speech fallback/);
    global.fetch=async(input,init)=>{
      assert.match(String(input),/\/v1\/audio\/synthesize$/);
      assert.equal((init!.body as FormData).get('language'),'hi-IN');
      const wav=new Uint8Array(44); wav.set(Buffer.from('RIFF'),0); wav.set(Buffer.from('WAVE'),8);
      return new Response(wav);
    };
    const speech=await synthesizeNvidiaSpeech('नमस्ते','hi');
    assert.equal(speech.mimeType,'audio/wav');
    assert.equal(Buffer.from(speech.audioBase64,'base64').subarray(0,4).toString(),'RIFF');
  } finally {
    global.fetch=realFetch;
    if(prior===undefined)delete process.env.NVIDIA_API_KEY; else process.env.NVIDIA_API_KEY=prior;
  }
});
test('Gemini image calls use only the Gemini key and validate structured output', async () => {
  const prior=process.env.GEMINI_API_KEY, realFetch=global.fetch;
  try {
    process.env.GEMINI_API_KEY='mock-gemini-key';
    global.fetch=async (input,init)=>{
      assert.equal(String(input),'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
      assert.equal(new Headers(init!.headers).get('x-goog-api-key'),'mock-gemini-key');
      assert.equal(new Headers(init!.headers).get('Authorization'),null);
      const body=JSON.parse(String(init!.body));
      assert.deepEqual(body.contents[0].parts[1].inlineData,{mimeType:'image/png',data:'AAAA'});
      assert.deepEqual(body.generationConfig.responseJsonSchema,schema);
      return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:'reasoning',thought:true},{text:'{"meals":12}'}]}}]});
    };
    const opts={system:'test',prompt:'test',schema,image:{mimeType:'image/png',base64:'AAAA'}};
    assert.equal(await requestNvidiaJson(opts),'{"meals":12}');
    global.fetch=async()=>new Response('no secrets in error',{status:429});
    await assert.rejects(requestNvidiaJson(opts),/Gemini API rate limit/);
  } finally {
    global.fetch=realFetch;
    if(prior===undefined)delete process.env.GEMINI_API_KEY;else process.env.GEMINI_API_KEY=prior;
  }
});
