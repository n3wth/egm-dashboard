// PostHog MCP analytics: one $mcp_tool_call event per call to a tool this server has, and one
// $mcp_initialize per handshake. Tool arguments, results and thrown error text are left out, so
// nothing a requester typed (names, emails) reaches PostHog.
const cut=(value,length=256)=>typeof value==='string'&&value?value.slice(0,length):undefined

function uuid7() {
  const bytes=crypto.getRandomValues(new Uint8Array(16)),time=Date.now()
  for(let i=0;i<6;i++) bytes[i]=Math.floor(time/2**(8*(5-i)))%256
  bytes[6]=bytes[6]&15|112
  bytes[8]=bytes[8]&63|128
  const hex=[...bytes].map(byte=>byte.toString(16).padStart(2,'0')).join('')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`
}

// The endpoint is stateless and issues no Mcp-Session-Id, so each request is its own session;
// the verified owner ID groups calls instead.
export function mcpEvent(event,{request,rpc,owner,server,startedAt},extra={}) {
  const params=rpc.params??{},meta=params._meta??{}
  const client=meta['io.modelcontextprotocol/clientInfo']??params.clientInfo
  const properties={
    $geoip_disable:true,
    $mcp_source:'posthog_mcp_analytics',
    $session_id:'ses_'+uuid7(),
    $mcp_server_name:server.name,
    $mcp_server_version:server.version,
    $mcp_client_name:cut(client?.name),
    $mcp_client_version:cut(client?.version),
    $mcp_protocol_version:cut(meta['io.modelcontextprotocol/protocolVersion'])??cut(request.headers.get('mcp-protocol-version'))??cut(params.protocolVersion),
    $mcp_client_user_agent:cut(request.headers.get('user-agent')),
    $mcp_vendor_client:cut(request.headers.get('x-anthropic-client')),
    ...extra
  }
  return {distinct_id:owner.id,event,timestamp:new Date(startedAt).toISOString(),properties:Object.fromEntries(Object.entries(properties).filter(([,value])=>value!==undefined))}
}

// failure is {type,message?}: a low-cardinality label and, only for this server's own fixed messages, the text.
export const toolCallProperties=(tool,durationMs,failure)=>({
  $mcp_tool_name:tool.name,
  $mcp_resource_name:tool.name,
  $mcp_tool_description:cut(tool.description,2048),
  $mcp_is_error:Boolean(failure),
  $mcp_duration_ms:durationMs,
  $mcp_error_type:failure?cut(failure.type)??'internal':undefined,
  $mcp_error_message:cut(failure?.message,2048)
})
