import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {createHash,timingSafeEqual} from 'node:crypto'

const definitions=[]
function tool(name,description,keys='',write=false){
  const required=keys.split(' ').filter(Boolean)
  const properties=Object.fromEntries(required.map(k=>[k,k==='file'?{type:'object'}:{type:'string',minLength:1}]))
  definitions.push({name,description,inputSchema:{type:'object',properties,required,additionalProperties:false},annotations:{readOnlyHint:!write}})
}
tool('list_tablets','List configured aliases')
tool('list_dashboards','List native dashboards','tablet')
tool('get_dashboard','Read native YAML and revision','tablet id')
tool('check_dashboard','Validate complete native YAML without saving','tablet id yaml')
tool('export_dashboard','Return portable file including entity IDs','tablet id')
tool('create_dashboard','Create blank dashboard, then list and read it to edit','tablet title',true)
tool('save_dashboard','Replace checked YAML using rev from get_dashboard. Returns previous YAML for undo','tablet id yaml rev',true)
tool('import_dashboard','Create new dashboard from export_dashboard file with entity IDs','tablet title file',true)
tool('screen_status','Read screen power','tablet')
tool('list_plugins','List installed plugins and the master switch without settings','tablet')
tool('plugin_status','Inspect one installed plugin by ID','tablet id')
tool('enable_plugin','Enable an installed plugin by ID','tablet id',true)
tool('disable_plugin','Disable an installed plugin by ID','tablet id',true)
tool('install_plugin','Install a reviewed ZIP matching trusted_plugin_sha256 in app options. Provide standard base64, up to 4 MiB.','tablet zip_base64',true)
for(const action of ['screenOn','screenOff','startScreensaver','stopScreensaver','reload'])
  tool(action,'Run '+action+' on tablet','tablet',true)

export function server({mcp_token,tablets,allow_writes,trusted_plugin_sha256=''}){
  if(!/^[!-~]{32,256}$/.test(mcp_token??'')) throw Error('Set a random MCP token of 32–256 printable ASCII characters without spaces')
  const devices=new Map()
  for(const t of tablets){
    const u=new URL(t.url)
    if(!['http:','https:'].includes(u.protocol)||u.origin+'/'!==u.href||!t.name||!t.password||devices.has(t.name)) throw Error('Check tablet names, base URLs and passwords')
    devices.set(t.name,{...t,url:u.origin})
  }
  const available=definitions.filter(d=>allow_writes===true||d.annotations.readOnlyHint)
  async function run(name,args){
    const schema=available.find(d=>d.name===name)?.inputSchema
    if(!schema||Object.keys(args).length!==schema.required.length) throw Error('Unavailable tool or invalid arguments')
    for(const [key,p] of Object.entries(schema.properties)){
      const v=args[key]
      if(!Object.hasOwn(args,key)||!v||typeof v!==p.type||Array.isArray(v)) throw Error('Invalid '+key)
    }
    if(name==='list_tablets') return [...devices.keys()]
    if(name==='install_plugin'){
      const bytes=Buffer.from(args.zip_base64,'base64')
      if(bytes.length>4194304 || bytes.length<22 || bytes.readUInt32LE(0)!==0x04034b50 ||
          bytes.toString('base64')!==args.zip_base64) throw Error('Expected a base64 ZIP up to 4 MiB')
      const digest=createHash('sha256').update(bytes).digest('hex')
      if(digest!==trusted_plugin_sha256?.trim().toLowerCase())
        throw Error('ZIP does not match trusted_plugin_sha256 in app configuration')
    }
    const {tablet,id,yaml,rev,title,file}=args
    const device=devices.get(tablet)
    if(!device) throw Error('Unknown tablet')
    async function post(path,body,token){
      const headers={'Content-Type':'application/json'}
      if(token) headers.Authorization='Bearer '+token
      const res=await fetch(device.url+'/api/'+path,{method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(20000)})
      if(!res.ok) throw Error('Tablet HTTP '+res.status)
      return res.json()
    }
    const {token}=await post('login',{password:device.password})
    if(!token) throw Error('Login failed')
    async function command(cmd,body={}){
      const r=await post('commands/'+cmd,body,token)
      if(r.ok!==true) throw Error(cmd+' failed. Check tablet version and permissions, then refresh.')
      return r.data??{ok:true}
    }
    const scope={id,scope:'dashboard'}
    switch(name){
      case 'list_dashboards':return command('dashboardList')
      case 'get_dashboard':return command('dashboardCode',scope)
      case 'check_dashboard':return command('dashboardCodeCheck',{...scope,yaml})
      case 'export_dashboard':return (await command('dashboardExport',{id,entityIds:true})).file
      case 'create_dashboard':return command('dashboardCreate',{title})
      case 'import_dashboard':return command('dashboardImport',{file,title,entityIds:true})
      case 'screen_status':return command('isScreenOn')
      case 'save_dashboard':{
        const before=await command('dashboardCode',scope)
        if(before.rev!==rev||!before.yaml) throw Error('Revision changed. Read again.')
        const check=await command('dashboardCodeCheck',{...scope,yaml})
        if(!Array.isArray(check.errors)||check.errors.length) throw Error('Validation failed. Run check_dashboard.')
        const saved=await command('dashboardCodeSave',{...scope,yaml,rev})
        if(!saved.rev||saved.errors?.length) throw Error('Save unconfirmed. Read again.')
        return {before,saved}
      }
      case 'list_plugins':
      case 'plugin_status':{
        const state=await command('getPluginState')
        if(!Array.isArray(state.plugins)) throw Error('Unexpected plugin state')
        const plugins=state.plugins.map(p=>{
          const info={}
          for(const key of ['id','name','version','enabled','running','status','active','error','lastError','capabilities']){
            const value=p[key]??p.manifest?.[key]
            if(value!=null && (typeof value!=='object'||key==='capabilities')) info[key]=value
          }
          return info
        })
        if(name==='list_plugins') return {enabled:state.enabled,plugins}
        const plugin=plugins.find(p=>p.id===id)
        if(!plugin) throw Error('Plugin ID not found')
        return {masterEnabled:state.enabled,plugin}
      }
      case 'enable_plugin':
      case 'disable_plugin':
        await command(name==='enable_plugin'?'enablePlugin':'disablePlugin',{id})
        return {id,accepted:true}
      case 'install_plugin':
        await command('installPlugin',{data:args.zip_base64,trusted:true})
        return {accepted:true,verify:'list_plugins'}
      default:return command(name)
    }
  }
  const secret=Buffer.from('Bearer '+mcp_token)
  return createServer(async(req,res)=>{
    function send(status,body){
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'})
      res.end(JSON.stringify(body))
    }
    if(req.url!='/mcp') return send(404)
    if(req.headers.origin) return send(403)
    const key=Buffer.from(req.headers.authorization||'')
    if(key.length!==secret.length||!timingSafeEqual(secret,key)) return send(401)
    if(req.method!=='POST') return send(405)
    let msg
    try{
      const chunks=[]
      let size=0
      for await(const chunk of req){
        if((size+=chunk.length)>6291456) return send(413)
        chunks.push(chunk)
      }
      msg=JSON.parse(Buffer.concat(chunks))
    }catch{return send(400,{jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})}
    const {id,method,params}=msg??{}
    const reply=result=>send(200,{jsonrpc:'2.0',id,result})
    if(msg?.jsonrpc!=='2.0'||typeof method!=='string') return send(400,{jsonrpc:'2.0',id:null,error:{code:-32600,message:'Invalid request'}})
    if(id===undefined) return send(202)
    switch(method){
      case 'initialize':return reply({protocolVersion:['2025-03-26','2025-06-18','2025-11-25'].includes(params?.protocolVersion)?params.protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'kiosk-satellite',version:'0.2.0'}})
      case 'ping':return reply({})
      case 'tools/list':return reply({tools:available})
      case 'tools/call':
        try{
          const data=await run(params.name,params.arguments??{})
          return reply({content:[{type:'text',text:JSON.stringify(data??null)}]})
        }catch(e){
          return reply({isError:true,content:[{type:'text',text:e.constructor===Error?e.message:'Check tablet connection and request format'}]})
        }
      default:return send(200,{jsonrpc:'2.0',id,error:{code:-32601,message:'Method not found'}})
    }
  })
}
if(import.meta.main){
  const app=server(JSON.parse(readFileSync("/data/options.json","utf8")))
  if(process.getuid()===0){process.setgroups([]);process.setgid(1000);process.setuid(1000)}
  app.listen(8794,'0.0.0.0',()=>console.log('Kiosk Satellite MCP listening on port 8794'))
}
