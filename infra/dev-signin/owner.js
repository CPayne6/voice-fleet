'use strict';
const welcome=document.querySelector('#welcome'), review=document.querySelector('#review'), complete=document.querySelector('#complete');
const signin=document.querySelector('#signin'), approve=document.querySelector('#approve'), sessions=document.querySelector('#sessions');
const error=document.querySelector('#error'), expiry=document.querySelector('#expiry');
const params=new URLSearchParams(location.search), codes=params.getAll('code');
const code=codes.length===1 && /^[a-f0-9-]{1,128}$/i.test(codes[0]) ? codes[0] : '';
history.replaceState(null,'',location.pathname);
let id, busy=false;
function fail(message){error.textContent=message;error.hidden=false;}
async function request(url,body){
  const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('Unavailable');
  return response.status===204?null:response.json();
}
signin.addEventListener('click',async()=>{
  if(busy)return;busy=true;signin.disabled=true;error.hidden=true;
  try {
    if(!code)throw Error('Missing request');
    await request('/dev/session',{});
    const value=await request('/api/devices/preview',{code});
    if(!value || typeof value.id!=='string' || !/^[a-f0-9-]{36}$/i.test(value.id) || !Array.isArray(value.bindings) || value.bindings.length<1 || value.bindings.length>10 || !Number.isFinite(Date.parse(value.expiresAt)))throw Error('Invalid request');
    sessions.replaceChildren();
    for(const binding of value.bindings){
      if(!binding || !['claude','codex'].includes(binding.provider) || typeof binding.displayName!=='string' || binding.displayName.length>32 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(binding.displayName))throw Error('Invalid request');
      const item=document.createElement('li'), icon=document.createElement('span'), text=document.createElement('span'), name=document.createElement('strong'), provider=document.createElement('small');
      icon.className='session-icon';icon.setAttribute('aria-hidden','true');icon.textContent=binding.provider==='claude'?'C':'X';
      name.textContent=binding.displayName;provider.textContent=binding.provider==='claude'?'Claude Code':'Codex';
      text.append(name,provider);item.append(icon,text);sessions.append(item);
    }
    id=value.id;expiry.textContent='This request expires at '+new Date(value.expiresAt).toLocaleTimeString()+'.';
    welcome.hidden=true;review.hidden=false;document.querySelector('#review-title').focus();
  } catch { fail('Could not load this request. Return to your chat and open a fresh link.'); }
  finally {busy=false;signin.disabled=false;}
});
approve.addEventListener('click',async()=>{
  if(busy||!id)return;const grant=document.querySelector('input[name="grant"]:checked')?.value;
  if(!['read','followup'].includes(grant))return;
  busy=true;approve.disabled=true;error.hidden=true;
  try {await request('/api/devices/'+encodeURIComponent(id)+'/approve',{grant});id=undefined;review.hidden=true;complete.hidden=false;document.querySelector('#complete-title').focus();}
  catch {fail('Could not grant access. Return to your chat and try again.');}
  finally {busy=false;approve.disabled=false;}
});
