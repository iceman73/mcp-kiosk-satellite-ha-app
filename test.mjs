import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {server} from './kiosk_satellite_mcp/server.mjs'

for(const allow_writes of [false,true]) test('MCP writes '+allow_writes,async t=>{
  async function listen(s){
    await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))
    t.after(()=>s.close())
    return 'http://127.0.0.1:'+s.address().port
  }
  let saves=0
  const url=await listen(createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req) body+=chunk
    const args=JSON.parse(body)
    if(req.url==='/api/login' && args.password==='demo') return res.end('{"token":"test"}')
    assert.equal(req.headers.authorization,'Bearer test')
    const cmd=req.url.split('/').pop()
    assert.equal(args.scope,'dashboard')
    if(cmd==='dashboardCodeSave') saves++
    const data={dashboardCode:{rev:'v1',yaml:'original'},dashboardCodeCheck:{errors:args.yaml==='bad'?['invalid']:[]},dashboardCodeSave:{rev:'v2'}}[cmd]
    res.end(JSON.stringify({ok:true,data}))
  }))
  const mcp_token='x'.repeat(40)
  const endpoint=await listen(server({allow_writes,mcp_token,tablets:[{name:'Kitchen',url,password:'demo'}]}))+'/mcp'
  assert.equal((await fetch(endpoint)).status,401)
  async function rpc(method,params){
    const r=await fetch(endpoint,{method:'POST',headers:{Authorization:'Bearer '+mcp_token,'Content-Type':'application/json'},body:JSON.stringify({id:1,jsonrpc:'2.0',method,params})})
    return (await r.json()).result
  }
  assert.ok((await rpc('initialize')).capabilities.tools)
  assert.equal((await rpc('tools/list')).tools.some(x=>x.name==='save_dashboard'),allow_writes)
  const save=(yaml,rev)=>rpc('tools/call',{name:'save_dashboard',arguments:{tablet:'Kitchen',id:'home',yaml,rev}})
  assert.ok((await save('bad','v1')).isError)
  assert.ok((await save('good','old')).isError)
  assert.equal(saves,0)
  const result=await save('good','v1')
  if(allow_writes) assert.equal(JSON.parse(result.content[0].text).before.yaml,'original')
  else assert.ok(result.isError)
  assert.equal(saves,Number(allow_writes))
})

import {createHash} from 'node:crypto'
test('Plugin settings stay private and installation requires an approved digest',async t=>{
  const calls=[]
  const zip=Buffer.alloc(28)
  zip.writeUInt32LE(0x04034b50)
  const zip_base64=zip.toString('base64')
  const mcp_token='z'.repeat(40)
  async function start(s){
    await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))
    t.after(()=>s.close())
    return 'http://127.0.0.1:'+s.address().port
  }
  const url=await start(createServer(async(req,res)=>{
    let body=''
    for await(const chunk of req) body+=chunk
    if(req.url==='/api/login') return res.end('{"token":"local"}')
    calls.push([req.url,JSON.parse(body)])
    res.end(JSON.stringify({ok:true,data:{enabled:true,plugins:[{id:'demo',enabled:true,settings:{secret:'private'}}]}}))
  }))
  for(const [allow_writes,approved] of [[false,true],[true,false],[true,true]]){
    const endpoint=await start(server({mcp_token,tablets:[{name:'Test',url,password:'local'}],allow_writes,
      trusted_plugin_sha256:approved?createHash('sha256').update(zip).digest('hex'):''}))
    async function call(name,args={}){
      const res=await fetch(endpoint+'/mcp',{method:'POST',headers:{Authorization:'Bearer '+mcp_token},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:{tablet:'Test',...args}}})})
      return (await res.json()).result
    }
    const list=await call('list_plugins')
    assert.equal(JSON.parse(list.content[0].text).plugins[0].id,'demo')
    assert.ok(!JSON.stringify(list).includes('private'))
    assert.ok((await call('plugin_status',{id:'missing'})).isError)
    assert.ok(JSON.parse((await call('plugin_status',{id:'demo'})).content[0].text).plugin.enabled)
    assert.ok((await call('install_plugin',{zip_base64:'wrong'})).isError)
    const result=await call('install_plugin',{zip_base64})
    assert.equal(!result.isError,allow_writes&&approved)
    for(const name of ['enable_plugin','disable_plugin'])
      assert.equal(!(await call(name,{id:'demo'})).isError,allow_writes)
  }
  assert.deepEqual(calls.filter(([p])=>p.endsWith('/installPlugin')),[['/api/commands/installPlugin',{data:zip_base64,trusted:true}]])
})
