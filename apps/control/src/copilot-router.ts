import {Router,type Router as ExpressRouter,type Request,type Response,type NextFunction} from 'express';
import {CopilotService} from './copilot-service';import type {Owner} from './copilot-store';
const exact=(value:unknown,keys:string[]):boolean=>!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===keys.sort().join(',');
/** Mount only after the hosted owner's Access and origin guards. */
export function createHostedCopilotRouter(service:CopilotService,resolveOwner:(res:Response)=>Owner|undefined):ExpressRouter{
 if(typeof resolveOwner!=='function')throw Error('Verified owner resolver required');const router=Router();
 const route=(action:(req:Request,owner:Owner)=>Promise<unknown>)=>(req:Request,res:Response,_next:NextFunction)=>{const owner=resolveOwner(res);if(!owner){res.sendStatus(401);return;}void action(req,owner).then(value=>res.json(value??{ok:true}),()=>res.status(400).json({error:'Request unavailable'}));};
 router.post('/connect',route(async(req,owner)=>{if(!exact(req.body,[]))throw Error('Invalid request');return service.begin(owner);}));
 router.get('/callback',(req,res)=>{const owner=resolveOwner(res);if(!owner){res.sendStatus(401);return;}if(typeof req.query.state!=='string'||typeof req.query.code!=='string'||Object.keys(req.query).sort().join(',')!=='code,state'){res.sendStatus(400);return;}void service.callback(owner,req.query.state,req.query.code).then(()=>res.redirect(303,'/login.html?copilot=connected'),()=>res.status(400).json({error:'Request unavailable'}));});
 router.get('/accounts',route(async(_req,owner)=>service.accounts(owner)));
 router.post('/accounts/:id/disconnect',route(async(req,owner)=>{const id=String(req.params.id);if(!/^\d{1,15}$/.test(id))throw Error('Invalid account');return service.disconnect(owner,Number(id));}));
 router.get('/repositories',route(async(req,owner)=>{if(typeof req.query.accountId!=='string'||!/^\d{1,15}$/.test(req.query.accountId))throw Error('Invalid request');return service.repositories(owner,Number(req.query.accountId));}));
 router.get('/repositories/selected',route(async(_req,owner)=>service.bindings(owner)));
 router.post('/repositories/select',route(async(req,owner)=>{if(!exact(req.body,['accountId','installationId','repositoryId','consent']))throw Error('Invalid request');return service.select(owner,req.body);}));
 router.post('/repositories/:id/revoke',route(async(req,owner)=>service.revoke(owner,String(req.params.id))));
 router.get('/tasks',route(async(req,owner)=>{if(typeof req.query.bindingId!=='string')throw Error('Invalid request');return service.tasks(owner,req.query.bindingId);}));
 router.post('/tasks',route(async(req,owner)=>{if(!exact(req.body,['bindingId','prompt','baseRef','idempotencyKey','consent']))throw Error('Invalid request');return service.start(owner,req.body);}));
 return router;
}
