// AudioWorklet. Mono PCM only, with no connection to the speakers.
// The worklet stops collecting samples after 20 seconds even if the UI stalls.
class LocalCapture extends AudioWorkletProcessor {
  constructor(){
    super()
    this.samples=new Int16Array(20*sampleRate)
    this.count=0
    this.port.onmessage=()=>this.finish()
  }
  finish(){
    if(!this.samples)return
    const audio=this.samples.slice(0,this.count)
    this.samples=null
    this.port.postMessage(audio,[audio.buffer])
  }
  process(inputs){
    if(!this.samples)return false
    const input=inputs[0]?.[0]
    if(input)for(const sample of input){
      this.samples[this.count++]=Math.max(-32768,Math.min(32767,Math.round(sample*32768)))
      if(this.count===this.samples.length){this.finish();return false}
    }
    return true
  }
}
registerProcessor('local-capture',LocalCapture)
