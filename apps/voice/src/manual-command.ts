import {parseCommand,WakeGate} from '@fleet/core';

const readOnly=new Set(['status','digest','stop','session-list','session-status','connector-session-list','connector-session-status','environment-list','environment-describe','projects']);
// Exact read-only paraphrases only; unrecognized input remains unchanged.
const alias=(text:string):string=>{
 let normalized=text.trim().replace(/[.!?]+$/,'').trim().replace(/\s+/g,' ').toLowerCase();
 for(let n=0;n<2;n++){const next=normalized.replace(/^(?:please|could you|can you|would you)\s+/,'');if(next===normalized)break;normalized=next;}
 normalized=normalized.replace(/[,;:]?\s+please$/,'').trim();
 if(['status','check status','check the status','what is the status','what is my status',"what's the status",'how are my tasks','how are my tasks doing'].includes(normalized))return 'check status';
 if(['what finished','what has finished',"what's finished",'anything finished',"what's done",'tell me what finished'].includes(normalized))return 'what finished';
 if(['stop','stop speaking','stop talking','stop the speech'].includes(normalized))return 'stop speaking';
 const scoped=/^(?:how(?:'s| is) (?:the )?session|what(?:'s| is) (?:the )?status of (?:the )?session) ([a-z][a-z0-9-]{0,31}) on ([a-z][a-z0-9-]{0,31})(?: doing)?$/.exec(normalized);
 if(scoped)return 'check session '+scoped[1]+' on '+scoped[2];
 const session=/^(?:how(?:'s| is) (?:the )?session|what(?:'s| is) (?:the )?status of (?:the )?session) ([a-z][a-z0-9-]{0,31})(?: doing)?$/.exec(normalized);
 if(session)return 'check session '+session[1];
 return text;
};
/** Applies only after an authenticated, deliberate Send; never dispatches itself. */
export class ManualCommand {
 private noInputs=0;
 private noMatches=0;
 private unsupported=0;
 private ambiguities=0;
 reset(){this.noInputs=0;this.noMatches=0;this.unsupported=0;this.ambiguities=0;}
 noInput():{reply:string}{this.noInputs++;return {reply:this.noInputs===1?"I didn't hear anything. Please try again.":'Tap Send after speaking, and check your microphone.'};}
 private denied():{reply:string}{this.unsupported++;return {reply:this.unsupported===1?'That action is not supported by voice.':'Voice cannot approve actions. Use the owner dashboard.'};}
 private unclear(ambiguous=false):{reply:string}{
  if(ambiguous){this.ambiguities++;return {reply:this.ambiguities===1?'Please choose one session or task and repeat.':'Say one task number, or name one session and connector.'};}
  this.noMatches++;
  return {reply:this.noMatches===1?"I didn't catch that. Please repeat.":'Try saying check status or what finished.'};
 }
 resolve(transcript:string,gate:WakeGate,wake:string,allowManager=false):{command:string;manager?:boolean}|{reply:string}{
  const input=transcript.trim();
  if(!input||/^\[(?:blank_audio|silence|no_speech)\]$/i.test(input)){gate.reset();return this.noInput();}
  if(input.length>2200){gate.reset();return this.unclear();}
  let command=gate.receive(input,wake);
  if(command===null){
   const candidate=alias(input),parsed=parseCommand(candidate);
   if(readOnly.has(parsed.kind)){this.reset();return {command:candidate};}
   if(parsed.kind!=='unknown')return {reply:'For changes, say your wake phrase first, then repeat your request.'};
   if(/\b(?:approv(?:e|al)|authori[sz]e)\b/i.test(input))return this.denied();
   return this.unclear(/\b(?:task|session|project)\b.*\b(?:and|or)\b/i.test(input));
  }
  // A recognizer may repeat the wake phrase; consume it only at the beginning.
  for(let n=0;n<3&&command;n++){
   const extra=gate.receive(command,wake);
   if(extra===null)break;
   command=extra;
  }
  if(command===''){this.reset();return {reply:'Listening.'};}
  const candidate=alias(command),parsed=parseCommand(candidate);
  if(parsed.kind==='unknown'){
   if(/\b(?:approv(?:e|al)|authori[sz]e)\b/i.test(candidate))return this.denied();
   // Only an explicit wake (including the wake-only listening window) reaches this branch.
   // A malformed Fleet control must never be reinterpreted as a free-form instruction.
   if(allowManager && managerRequest(candidate)){this.reset();return {command:candidate,manager:true};}
   return this.unclear(/\b(?:task|session|project)\b.*\b(?:and|or)\b/i.test(candidate));
  }
  this.reset();return {command:candidate};
 }
}

export function managerRequest(text:string):boolean {
  if(text.length>2000 || !/[a-z]/i.test(text) || /[\x00-\x1f\x7f]/.test(text)) return false;
  const input=text.trim().replace(/^(?:(?:please|could you|can you|would you)[,\s]+)+/i,'');
  return !/^(?:confirm|prepare|queue|cue|q|snooze|stop|digest|status|cancel|revoke|unpair|list (?:sessions?|projects?|environments?|plugins?)|(?:start|create|check|tell|ask|describe|switch to) (?:the )?(?:session|environment|agent|task|plugin|project|copilot|status)|(?:live|batch) mode)\b/i.test(input)
    && !/\b(?:approv\w*|authori[sz]\w*|force[\s-]*push|(?:tell|check) session|on paired)\b/i.test(input);
}
