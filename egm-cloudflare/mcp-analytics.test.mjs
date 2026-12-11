import test from 'node:test'
import assert from 'node:assert/strict'
import {mcp} from './mcp-server.mjs'

const b64=value=>Buffer.from(value).toString('base64url')
const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify'])
const jwk={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'k1'}
const env={APP_URL:'https://egm.example',WORKOS_AUTHKIT_DOMAIN:'https://auth.example',WORKOS_OWNER_USER_ID:'user_owner',POSTHOG_PROJECT_TOKEN:'phc_test',POSTHOG_HOST:'https://us.i.posthog.com'}
const pending=[{request_id:'user_p',email:'person@example.com',name:'Person',created_at:'2026-01-01',status:'pending'}]
env.DB={prepare:sql=>({all:async()=>{if(env.DB.down)throw new TypeError('db down');return {results:pending}},bind:()=>({first:async()=>({id:'user_owner',verified:1,status:'approved'}),run:async()=>({meta:{changes:0}})})})}
async function bearer() {
  const head=b64(JSON.stringify({alg:'RS256',kid:'k1'}))
  const body=b64(JSON.stringify({iss:env.WORKOS_AUTHKIT_DOMAIN,aud:env.APP_URL+'/mcp',sub:'user_owner',exp:Math.floor(Date.now()/1000)+300}))
  return `Bearer ${head}.${body}.${b64(await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(`${head}.${body}`)))}`
}
// Runs one JSON-RPC request and returns the response plus every event sent to PostHog after it.
async function call(rpc,headers={}) {
  const sent=[],waiting=[],original=globalThis.fetch
  globalThis.fetch=async(url,init)=>{
    if(String(url)===env.WORKOS_AUTHKIT_DOMAIN+'/oauth2/jwks') return Response.json({keys:[jwk]})
    assert.equal(String(url),'https://us.i.posthog.com/i/v0/e/')
    sent.push(JSON.parse(init.body))
    return new Response('',{status:200})
  }
  try {
    const request=new Request(env.APP_URL+'/mcp',{method:'POST',headers:{authorization:await bearer(),'user-agent':'claude-code/2.1.0',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,...rpc})})
    let response,thrown
    try {response=await mcp(request,env,{waitUntil:promise=>waiting.push(promise)})} catch(error) {thrown=error}
    await Promise.all(waiting)
    return {response,thrown,sent}
  } finally {globalThis.fetch=original}
}

test('a successful tool call sends one $mcp_tool_call without arguments or results',async()=>{
  const {response,sent}=await call({method:'tools/call',params:{name:'list_access_requests',arguments:{},_meta:{'io.modelcontextprotocol/clientInfo':{name:'claude-code',version:'2.1.0'},'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}})
  assert.deepEqual(JSON.parse((await response.json()).result.content[0].text),pending)
  assert.equal(sent.length,1)
  const [{api_key,distinct_id,event,timestamp,properties:p}]=sent
  assert.equal(api_key,'phc_test');assert.equal(distinct_id,'user_owner');assert.equal(event,'$mcp_tool_call')
  assert.ok(Math.abs(Date.parse(timestamp)-Date.now())<5000)
  assert.equal(p.$mcp_source,'posthog_mcp_analytics');assert.equal(p.$mcp_server_name,'egm-approvals');assert.equal(p.$mcp_server_version,'1.1.0')
  assert.equal(p.$mcp_tool_name,'list_access_requests');assert.equal(p.$mcp_resource_name,'list_access_requests');assert.match(p.$mcp_tool_description,/^List verified people/)
  assert.strictEqual(p.$mcp_is_error,false);assert.equal(typeof p.$mcp_duration_ms,'number')
  assert.match(p.$session_id,/^ses_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(p.$mcp_client_name,'claude-code');assert.equal(p.$mcp_client_version,'2.1.0');assert.equal(p.$mcp_protocol_version,'2026-07-28')
  assert.equal(p.$mcp_client_user_agent,'claude-code/2.1.0');assert.equal(p.$geoip_disable,true)
  assert.ok(!('$mcp_error_type' in p)&&!('$mcp_parameters' in p)&&!('$mcp_response' in p))
  assert.ok(!JSON.stringify(sent).includes('person@example.com'))
})
test('rejected arguments are captured as a validation failure and the reply is unchanged',async()=>{
  const {response,sent}=await call({method:'tools/call',params:{name:'decide_access_request',arguments:{request_id:'user_p',decision:'maybe'}}},{'mcp-protocol-version':'2025-11-25'})
  assert.deepEqual((await response.json()).error,{code:-32602,message:'Invalid tool arguments'})
  const p=sent[0].properties
  assert.equal(sent.length,1);assert.equal(p.$mcp_tool_name,'decide_access_request');assert.strictEqual(p.$mcp_is_error,true)
  assert.equal(p.$mcp_error_type,'validation');assert.equal(p.$mcp_error_message,'Invalid tool arguments');assert.equal(p.$mcp_protocol_version,'2025-11-25')
})
test('a thrown error is rethrown and captured by type without its message',async()=>{
  env.DB.down=true
  const {response,thrown,sent}=await call({method:'tools/call',params:{name:'list_access_requests'}})
  env.DB.down=false
  assert.equal(response,undefined);assert.equal(thrown.message,'db down')
  assert.strictEqual(sent[0].properties.$mcp_is_error,true);assert.equal(sent[0].properties.$mcp_error_type,'TypeError');assert.ok(!('$mcp_error_message' in sent[0].properties))
})
test('the request-start timestamp reaches PostHog, and events without one get the send time',async()=>{
  const {capturePosthogEvent}=await import('./ai-analytics.mjs')
  const sent=[],fetcher=async(url,init)=>{sent.push(JSON.parse(init.body));return new Response('',{status:200})}
  assert.equal(await capturePosthogEvent(env,{distinct_id:'user_owner',event:'$mcp_tool_call',timestamp:'2026-01-02T03:04:05.678Z',properties:{}},fetcher),true)
  assert.equal(await capturePosthogEvent(env,{distinct_id:'user_owner',event:'dashboard_signed_in',properties:{}},fetcher),true)
  assert.equal(sent[0].timestamp,'2026-01-02T03:04:05.678Z')
  assert.ok(Math.abs(Date.parse(sent[1].timestamp)-Date.now())<5000)
})
test('unknown tools and other methods send no tool call; initialize sends a handshake',async()=>{
  assert.deepEqual((await call({method:'tools/call',params:{name:'made_up',arguments:{}}})).sent,[])
  assert.deepEqual((await call({method:'tools/list'})).sent,[])
  const {response,sent}=await call({method:'initialize',params:{protocolVersion:'2025-11-25',clientInfo:{name:'chatgpt',version:'1'}}})
  assert.equal((await response.json()).result.serverInfo.name,'egm-approvals')
  assert.equal(sent.length,1);assert.equal(sent[0].event,'$mcp_initialize');assert.equal(sent[0].distinct_id,'user_owner')
  assert.equal(sent[0].properties.$mcp_client_name,'chatgpt');assert.equal(sent[0].properties.$mcp_protocol_version,'2025-11-25');assert.equal(sent[0].properties.$mcp_source,'posthog_mcp_analytics')
})
test('a failing or unconfigured PostHog never changes the tool result',async()=>{
  const original=globalThis.fetch,waiting=[]
  globalThis.fetch=async url=>{if(String(url).endsWith('/oauth2/jwks'))return Response.json({keys:[jwk]});throw Error('down')}
  try {
    const request=()=>bearer().then(authorization=>new Request(env.APP_URL+'/mcp',{method:'POST',headers:{authorization},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'list_access_requests',arguments:{}}})}))
    assert.ok((await (await mcp(await request(),env,{waitUntil:promise=>waiting.push(promise)})).json()).result)
    assert.deepEqual(await Promise.all(waiting),[false])
    assert.ok((await (await mcp(await request(),{...env,POSTHOG_HOST:undefined})).json()).result)
  } finally {globalThis.fetch=original}
})
