'use strict'
const {spawnSync}=require('node:child_process')
function executeFixture(command) {
 const python=String.raw`import base64,hashlib,http.server,os,pathlib,subprocess,sys,tempfile,threading
command=base64.b64decode(sys.argv[1]).decode()
payload=b'fleet harmless archive fixture'
class Handler(http.server.BaseHTTPRequestHandler):
 def do_GET(self):
  self.send_response(200);self.end_headers();self.wfile.write(payload)
 def log_message(self,*args):pass
server=http.server.HTTPServer(('127.0.0.1',0),Handler);threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory() as tmp:
 fake=pathlib.Path(tmp)/'npx';fake.write_text('#!/bin/sh\nprintf "%s\\n" "$@" > '+tmp+'/args\n');fake.chmod(0o755)
 env=os.environ.copy();env['PATH']=tmp+os.pathsep+env['PATH'];env['FLEET_ARGS']=tmp+'/args'
 command=command.replace('https://devices.example.test/releases/connect.tgz','http://127.0.0.1:'+str(server.server_port)+'/fixture.tgz').replace('b'*64,hashlib.sha256(payload).hexdigest())
 result=subprocess.run(['bash','-c',command],env=env,capture_output=True,text=True)
 if result.returncode:raise SystemExit('generated command failed: '+result.stderr)
 args=pathlib.Path(env['FLEET_ARGS']).read_text()
 if 'fleet-connect\nconnect\n' not in args or 'agent\n' not in args:raise SystemExit('unexpected npx arguments')
 print('PASS: generated shell downloaded loopback bytes, checked checksum, and invoked stub')
server.shutdown()`
 const args=['-c',python,Buffer.from(command).toString('base64')]
 const proc=process.platform==='win32'?spawnSync('wsl.exe',['--exec','python3',...args],{encoding:'utf8'}):spawnSync('python3',args,{encoding:'utf8'})
 if(proc.status!==0)throw Error(proc.stderr||proc.stdout||String(proc.error)); process.stdout.write(proc.stdout)
}
module.exports={executeFixture}
