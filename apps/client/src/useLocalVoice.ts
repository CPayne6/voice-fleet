import {useCallback,useEffect,useRef,useState} from 'react'

export const localVoice=document.getElementById('root')?.dataset.voice==='true'
export const demo=document.getElementById('root')?.dataset.demo==='true'
type Action={controller:AbortController;audio:AudioContext;stream?:MediaStream;worklet?:AudioWorkletNode;timer?:number}

export function useLocalVoice(version:string,draft:(text:string)=>void){
  const [phase,phaseTo]=useState<'idle'|'opening'|'listening'|'transcribing'|'preparing'|'playing'>('idle')
  const [notice,say]=useState('')
  const action=useRef<Action|null>(null)
  const end=useCallback((message='')=>{
    const item=action.current
    if(item){
      action.current=null
      clearTimeout(item.timer)
      item.controller.abort()
      item.stream?.getTracks().forEach(track=>track.stop())
      item.worklet?.port.close()
      void item.audio.close().catch(()=>{})
    }
    phaseTo('idle')
    say(message)
  },[])
  useEffect(()=>{
    const hide=()=>{if(document.hidden&&action.current)end('Stopped when the page was hidden.')}
    const leave=()=>end()
    document.addEventListener('visibilitychange',hide)
    window.addEventListener('pagehide',leave)
    return ()=>{document.removeEventListener('visibilitychange',hide);window.removeEventListener('pagehide',leave);end()}
  },[end])

  async function start(reply?:string){
    if(action.current||!localVoice||document.hidden)return
    const controller=new AbortController()
    const {signal}=controller
    const post=async(route:string,body:BodyInit,type:string)=>{
      const response=await fetch('/dev/manager/'+route,{method:'POST',body,signal,redirect:'error',cache:'no-store',
        headers:{'Content-Type':type,'X-Fleet-Manager':version}})
      if(!response.ok)throw Error('Speech unavailable')
      return response
    }
    try{
      const audio=new AudioContext(reply?{}:{sampleRate:16000})
      const item:Action={controller,audio}
      action.current=item
      item.timer=window.setTimeout(()=>end('Voice timed out. You can still type.'),45000)
      phaseTo(reply?'preparing':'opening')
      say(reply?'Preparing audio…':'Opening microphone…')
      await audio.resume()
      signal.throwIfAborted()
      if(reply){
        const response=await post('speak',JSON.stringify({text:reply.replace(/\s+/g,' ')}),'application/json')
        const source=audio.createBufferSource()
        source.buffer=await audio.decodeAudioData(await response.arrayBuffer())
        signal.throwIfAborted()
        source.connect(audio.destination)
        source.onended=()=>{if(!signal.aborted)end()}
        source.start()
        phaseTo('playing')
        say('Playing on this device')
        return
      }
      if(audio.sampleRate!==16000)throw Error('Unsupported device')
      await post('ready','{}','application/json')
      await audio.audioWorklet.addModule('/dev/manager/capture.js',{credentials:'same-origin'})
      signal.throwIfAborted()
      const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1},video:false})
      if(signal.aborted){stream.getTracks().forEach(track=>track.stop());return}
      item.stream=stream
      const track=stream.getAudioTracks()[0]
      if(!track||track.readyState!=='live'||document.hidden)throw Error('Microphone unavailable')
      track.onended=()=>{if(!signal.aborted)end('Microphone disconnected. Nothing was sent.')}
      const mic=audio.createMediaStreamSource(stream)
      const worklet=new AudioWorkletNode(audio,'local-capture',{numberOfOutputs:0})
      item.worklet=worklet
      worklet.onprocessorerror=()=>{if(!signal.aborted)end('Recording failed. You can still type.')}
      worklet.port.onmessage=async({data}:{data:Int16Array})=>{
        if(signal.aborted)return
        stream.getTracks().forEach(track=>track.stop())
        item.stream=undefined
        worklet.port.close()
        phaseTo('transcribing')
        say('Transcribing on this PC…')
        try{
          if(data.length<4800)throw Error('Too short')
          const response=await post('transcribe',data.buffer as ArrayBuffer,'application/octet-stream')
          const {text}=await response.json()
          signal.throwIfAborted()
          draft(text)
          end('Review the transcript before sending.')
        }catch{if(!signal.aborted)end('No transcript. Try again or type your message.')}
      }
      mic.connect(worklet)
      phaseTo('listening')
      say('Recording · 20 seconds max')
    }catch{if(!signal.aborted)end(reply?'Audio unavailable. Read the reply above.':'Microphone unavailable. You can still type.')}
  }
  return {phase,notice,start,end,stop:()=>action.current?.worklet?.port.postMessage('stop')}
}
