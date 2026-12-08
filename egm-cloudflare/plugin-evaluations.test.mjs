import assert from 'node:assert/strict'
import test from 'node:test'
import {handle, seal} from './worker.mjs'

test('plugin evaluation HTML and its snapshot use the approved EGM session', async () => {
  const SESSION_SECRET='a'.repeat(64)
  const APP_URL='https://egm.n3wth.com'
  const token=await seal({sid:'eval-session'},SESSION_SECRET,'session')
  const reads=[]
  let status='pending'
  const env={
    APP_URL,
    SESSION_SECRET,
    DB:{prepare:()=>({bind:()=>({first:async()=>({id:'viewer',status,verified:1})})})},
    PLUGIN_EVALUATIONS:{get:async key=>{reads.push(key);return {body:'private artifact'}}}
  }
  const view='/plugin-evaluations/view/'
  const snapshot='snapshot.'+'a'.repeat(64)+'.json'
  const request=(path,method='GET')=>new Request(APP_URL+path,{method,headers:{cookie:'__Host-egm_session='+token}})
  const signIn=await handle(new Request(APP_URL+'/plugin-evaluations'),env)
  assert.match(await signIn.text(),/Continue with Google/)
  assert.equal((await handle(new Request(APP_URL+view+snapshot),env)).status,401)
  assert.equal((await handle(request(view),env)).status,403)
  assert.deepEqual(reads,[])

  status='approved'
  const html=await handle(request(view),env)
  assert.equal(html.status,200)
  assert.equal(html.headers.get('x-frame-options'),'SAMEORIGIN')
  assert.equal(html.headers.get('cache-control'),'private, no-store')
  const data=await handle(request(view+snapshot,'HEAD'),env)
  assert.equal(data.headers.get('content-type'),'application/json')
  assert.equal(await data.text(),'')
  assert.equal((await handle(request(view+'anything.json'),env)).status,404)
  assert.equal((await handle(request(view,'POST'),env)).status,405)
  assert.deepEqual(reads,['index.html',snapshot])
})
