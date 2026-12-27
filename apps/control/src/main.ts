import 'reflect-metadata';
import { Controller, Get, Module, OnApplicationShutdown, ServiceUnavailableException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { Request, Response, NextFunction, RequestHandler } from 'express';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { WorkerListener } from './listener';
import { Announcements } from '@fleet/core';
import { migrate } from './database';
import { createAccessVerifier } from './access';
import { ownerMarker } from './owner-marker';
import { createSpeechService, sendSpeech, type SpeechService } from './speech';
import { CopilotStore, migrateCopilot } from './copilot-store';
import { CopilotService } from './copilot-service';
import { createCopilotController } from './copilot-controller';
import { createServiceVerifier, isAgentRoute } from './service-access';
import { PairingStore } from './pairing';
import { createPairingControllers } from './pairing-controller';
import { createPairingInstructionController } from './pairing-instructions';
import { PairedBroker, pairedNamespace } from './paired-broker';
import { PairedEvents } from './paired-events';
import { JobStore } from './jobs';
import { ApprovalStore } from './approvals';
import { loadConnectors } from './connectors';
import { LinkedPlugins, loadPlugins } from './plugins';
import { PluginLinks } from './plugin-links';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { securityHeaders } from './security-headers';
import { allowedProject } from './projects';
import { VoiceRoom } from './voice-room';
import { attachLive } from './live';
import { supervise, workerMode, type Mode } from './supervisor';
import { BadRequestException, Body, Param, ParseUUIDPipe, Post, Req, Res, UnauthorizedException } from '@nestjs/common';

const pool = process.env.PGHOST ? new Pool() : undefined;

@Controller()
class DemoController implements OnApplicationShutdown {
  @Get('health')
  async health() {
    if (pool) {
      try { await pool.query('SELECT 1'); }
      catch { throw new ServiceUnavailableException('Database unavailable'); }
    }
    return { status: 'ok', simulation: !pool };
  }

  onApplicationShutdown() { return pool?.end(); }

  @Get('demo')
  demo() {
    const voice = new Announcements();
    voice.mode = 'digest';
    voice.receive({ id: '1', task: 1, kind: 'verified' });
    voice.receive({ id: '2', task: 1, kind: 'completed' });
    const immediate = voice.receive({ id: '3', task: 2, kind: 'approval' });
    return { immediate, digest: voice.drain() };
  }
}

function accessVerifier() {
  const { CF_ACCESS_TEAM: team, CF_ACCESS_AUD: audience, CF_ACCESS_OWNER: owner } = process.env;
  if (!team && !audience && !owner) {
    if (process.env.PGDATABASE === 'fleet_prod' || process.env.NODE_ENV === 'production' ||
        (process.env.FLEET_BIND && process.env.FLEET_BIND !== '127.0.0.1')) {
      throw new Error('Cloudflare Access configuration is required in production');
    }
    return undefined;
  }
  if (!team || !audience || !owner || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(team)) {
    throw new Error('Invalid or incomplete Cloudflare Access configuration');
  }
  return createAccessVerifier({ issuer: `https://${team}.cloudflareaccess.com`, audience, owner });
}

async function bootstrap() {
  if (process.env.FLEET_HOSTED_MODE) throw Error('Hosted mode is not yet available; refusing single-owner startup');
  const verify = accessVerifier();
  if (pool) {
    try {
      const client = await pool.connect();
      try { await migrate(sql => client.query(sql)); }
      finally { client.release(); }
    } catch (error) {
      await pool.end();
      throw error;
    }
  }
  const agentAudience = process.env.CF_ACCESS_AGENT_AUD;
  const agentClientId = process.env.CF_ACCESS_AGENT_CLIENT_ID;
  if (!!agentAudience !== !!agentClientId || ((agentAudience || agentClientId) && (!verify || !pool || !process.env.FLEET_PLUGIN_OWNER_SUB || !process.env.CF_ACCESS_TEAM || agentAudience === process.env.CF_ACCESS_AUD))) throw Error('Invalid paired agent configuration');
  const agentVerify = agentAudience && agentClientId ? createServiceVerifier({ issuer:'https://'+process.env.CF_ACCESS_TEAM+'.cloudflareaccess.com', audience:agentAudience, clientId:agentClientId }) : undefined;
  const { app, io } = await createApp(pool ? new JobStore(pool) : undefined, verify, workerMode(), pool ? new ApprovalStore(pool) : undefined, undefined, pool, agentVerify);
  app.enableShutdownHooks();
  if (pool) await listenForWorkerChanges(app, io);
  await app.listen(3210, process.env.FLEET_BIND ?? '127.0.0.1');
}

async function listenForWorkerChanges(app: NestExpressApplication, io: ReturnType<typeof attachLive>) {
  const listener = new WorkerListener(() => io.emit('jobs:changed'));
  listener.start();
  app.getHttpServer().once('close', () => { void listener.close(); });
}
export async function createApp(store?: JobStore, verify?: (token: string) => Promise<string>, mode: Mode = 'disabled',
  approvals?: ApprovalStore, beforeStatic?: RequestHandler, pluginDb: ConstructorParameters<typeof PluginLinks>[0] | undefined = pool, verifyAgent?: (token:string)=>Promise<void>, speech:SpeechService = createSpeechService(process.env.FLEET_LOCAL_SPEECH==='1')) {
  if (process.env.FLEET_HOSTED_MODE) throw Error('Hosted mode is not yet available; refusing single-owner startup');
  if (!store && mode !== 'disabled') throw Error('Workers require a database');
  const connectors = loadConnectors();
  const hasEnvironment = Array.from(connectors.values()).some(connector => connector.capabilities !== undefined);
  const catalog = loadPlugins();
  const owner = process.env.FLEET_PLUGIN_OWNER_SUB;
  const accountEmail = process.env.CF_ACCESS_OWNER;
  const team = process.env.CF_ACCESS_TEAM;
  const issuer = team && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(team) ? 'https://'+team+'.cloudflareaccess.com' : undefined;
  if (hasEnvironment && (!verify || !issuer || !owner?.trim())) {
    throw Error('Management environments require an authenticated pinned owner');
  }
  const verifiedOwners = new WeakMap<Request,string>();
  let plugins: LinkedPlugins | undefined;
  if (verifyAgent && (!verify || !pluginDb || !team || !owner)) throw Error('Paired agents require authenticated owner and database');
  const pairing = verifyAgent && pluginDb && team && owner ? new PairingStore(pluginDb, 'https://'+team+'.cloudflareaccess.com', owner) : undefined;
  const broker = pairing ? new PairedBroker(pairing) : undefined;
  const pairedEvents = pairing && pluginDb ? new PairedEvents(pluginDb, 'https://'+team+'.cloudflareaccess.com', owner!) : undefined;
  if (catalog.names().length) {
    if (!verify || !team || !owner?.trim() || !store || !pluginDb) {
      throw Error('Voice plugins require an authenticated owner and database');
    }
    plugins = new LinkedPlugins(catalog, new PluginLinks(pluginDb, 'https://'+team+'.cloudflareaccess.com', owner));
  }
  // Only the pinned owner can enter a single-owner room with external agent access.
  const verifyOwner = verify && (async (token: string) => {
    const subject = await verify(token);
    if ((plugins || pairing || hasEnvironment) && subject !== owner) throw new ForbiddenException();
    return subject;
  });
  const copilotValues=[process.env.FLEET_COPILOT_ORIGIN,process.env.FLEET_COPILOT_CLIENT_ID,process.env.FLEET_COPILOT_CLIENT_SECRET,process.env.FLEET_COPILOT_KEY];
  let copilot:CopilotService|undefined;
  if(copilotValues.some(Boolean)){
    const [publicOrigin,clientId,clientSecret,keyText]=copilotValues;
    if(!publicOrigin||!clientId||!clientSecret||!keyText||!verifyOwner||!issuer||!pluginDb)throw Error('Incomplete hosted Copilot configuration');
    const parsed=new URL(publicOrigin);if(parsed.protocol!=='https:'||parsed.origin!==publicOrigin||parsed.username||parsed.password)throw Error('Invalid hosted Copilot origin');
    const key=Buffer.from(keyText,'base64');if(key.length!==32||key.toString('base64')!==keyText)throw Error('Invalid hosted Copilot key');
    await migrateCopilot(sql=>pluginDb.query(sql));
    copilot=new CopilotService(new CopilotStore(pluginDb),{clientId,clientSecret,callback:publicOrigin+'/api/copilot/callback'},key);
  }
  const CopilotController=copilot&&issuer?createCopilotController(copilot,req=>{const subject=verifiedOwners.get(req);return subject?{issuer,subject}:undefined;}):undefined;
  let stop: (() => Promise<void>) | undefined;
  let voice: VoiceRoom | undefined;
  @Controller('api/worker')
  class WorkerController {
    @Get()
    async state() {
      const runners = store ? await store.runners() : [];
      return { mode, runners };
    }
    async onModuleDestroy() { await stop?.(); }
  }
  function jobs() {
    if (!store) throw new ServiceUnavailableException('Configure PostgreSQL to enable jobs');
    return store;
  }

  @Controller('api/account')
  class AccountController {
    @Get()
    account(@Req() req:Request) {
      const subject=verifiedOwners.get(req);
      return verify && accountEmail && issuer && subject ? { authenticated: true, email: accountEmail, ownerMarker:ownerMarker(issuer,subject), ...(copilot?{capabilities:{copilot:true}}:{}) } : { authenticated: false };
    }
  }

  @Controller('api/jobs')
  class JobsController {
    @Get()
    list() { return jobs().list(); }

    @Get(':id/events')
    history(@Param('id', ParseUUIDPipe) id: string) { return jobs().history(id); }

    @Post()
    async create(@Body() body: {requestId?: unknown; goal?: unknown; project?: unknown}) {
      if (typeof body?.requestId !== 'string' || !/^[\w-]{1,100}$/.test(body.requestId) ||
          typeof body.goal !== 'string' || !body.goal.trim() || body.goal.length > 2000) {
        throw new BadRequestException('Provide a request ID and a goal of up to 2000 characters');
      }
      if (body.project !== undefined && !allowedProject(body.project)) throw new BadRequestException('Unknown project');
      const job = await jobs().create(body.requestId, body.goal.trim(), body.project);
      io.emit('jobs:changed');
      return job;
    }

    @Post(':id/cancel')
    async cancel(@Param('id', ParseUUIDPipe) id: string) {
      const job = await jobs().cancel(id);
      io.emit('jobs:changed');
      return job;
    }

    @Post(':id/instructions')
    async steer(@Param('id', ParseUUIDPipe) id: string, @Body() body: {requestId?: unknown; message?: unknown}) {
      if (typeof body?.requestId !== 'string' || !/^[\w-]{1,100}$/.test(body.requestId) ||
          typeof body.message !== 'string' || !body.message.trim() || body.message.length > 2000) {
        throw new BadRequestException('Provide a request ID and a follow-up of up to 2000 characters');
      }
      await jobs().steer(id, body.requestId, body.message.trim());
      io.emit('jobs:changed');
      return { accepted: true };
    }
  }

  @Controller('api/approvals')
  class ApprovalsController {
    @Get()
    pending() { return approvals?.pending() ?? []; }

    @Post('sample')
    async sample() {
      if (!approvals || mode !== 'fixture') throw new BadRequestException('Test workers only');
      const item = await approvals.sample();
      io.emit('jobs:changed');
      return item;
    }

    @Post(':id')
    async decide(@Param('id', ParseUUIDPipe) id:string, @Body('decision') decision: unknown) {
      if (!approvals || (decision !== 'approved' && decision !== 'denied')) throw new BadRequestException();
      const item = await approvals.decide(id, decision);
      io.emit('jobs:changed');
      return item;
    }
  }
  @Controller('api/plugins')
  class PluginController {
    @Get()
    async list() { return { plugins: plugins ? await plugins.catalog() : [] }; }

    @Post(':name/:operation')
    async change(@Param('name') name: string, @Param('operation') operation: string, @Body() body: unknown) {
      if (!plugins || (operation !== 'link' && operation !== 'unlink')) throw new NotFoundException();
      if (!body || typeof body !== 'object' || Object.keys(body).length !== 1 || !Object.hasOwn(body, 'binding')) {
        throw new BadRequestException();
      }
      const linked = operation === 'link';
      if (!await plugins.setLinked(name, (body as { binding: unknown }).binding, linked)) throw new ConflictException();
      return { linked };
    }
  }
  @Controller('api/voice')
  class VoiceController {
    @Post('speech')
    async speech(@Req() req:Request,@Res() res:Response) {
      const subject=verifiedOwners.get(req),origin=req.get('Origin');
      if(!verifyOwner||!issuer||!subject) {res.sendStatus(401);return;}
      if(!origin||!['https://'+req.headers.host,'http://'+req.headers.host].includes(origin)||!req.is('application/json')) {res.sendStatus(403);return;}
      await sendSpeech(req,res,JSON.stringify([issuer,subject]),speech);
    }
    @Post('token')
    async issue(@Req() req: Request) {
      if (!voice) throw new ServiceUnavailableException('Voice is unavailable');
      let expiresAt: number | undefined;
      if (verify) {
        // The Access middleware has already authenticated this exact assertion.
        try {
          const claims = JSON.parse(Buffer.from(req.get('Cf-Access-Jwt-Assertion')!.split('.')[1], 'base64url').toString());
          if (!Number.isSafeInteger(claims.exp) || claims.exp*1000 <= Date.now()) throw Error();
          expiresAt = claims.exp*1000;
        } catch { throw new UnauthorizedException(); }
      }
      const result=await voice.issue(expiresAt);
      const subject=verifiedOwners.get(req);
      return verify && issuer && subject ? {...result,ownerMarker:ownerMarker(issuer,subject)} : result;
    }
    async onModuleDestroy() { await voice?.close(); }
  }
  const guardOwner = async (req:Request) => { const token = req.get('Cf-Access-Jwt-Assertion'); if (!token || !verifyOwner) throw new UnauthorizedException(); try { await verifyOwner(token); } catch { throw new UnauthorizedException(); } };
  const guardAgent = async (req:Request) => { const token = req.get('Cf-Access-Jwt-Assertion'); if (!token || !verifyAgent) throw new UnauthorizedException(); try { await verifyAgent(token); } catch { throw new UnauthorizedException(); } };
  const pairingControllers = pairing ? Object.values(createPairingControllers(pairing,guardOwner,guardAgent)) : [];
  const PairingInstructionController = pairing && broker ? createPairingInstructionController(pairing,broker,guardOwner) : undefined;
  @Controller('api/paired')
  class PairedTransportController {
    private proof(req:Request) { const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.get('Authorization') ?? ''); if (!match) throw new UnauthorizedException(); return match[1]; }
    @Post(':id/events')
    async events(@Req() req:Request,@Param('id',ParseUUIDPipe) id:string,@Body() body:{sessionId:string;generation:string;id:string;kind:import('./paired-events').PairedKind;occurredAt:string}) {
      await guardAgent(req);
      if (!pairedEvents || !body || Object.keys(body).sort().join(',') !== 'generation,id,kind,occurredAt,sessionId') throw new BadRequestException();
      try { return {accepted:await pairedEvents.record(id,this.proof(req),body)}; } catch { throw new UnauthorizedException(); }
    }
    @Post(':id/poll')
    async poll(@Req() req:Request,@Param('id',ParseUUIDPipe) id:string,@Body() body:{sessionId:string;generation:string}) {
      await guardAgent(req); if (!broker || !body || Object.keys(body).sort().join(',') !== 'generation,sessionId') throw new BadRequestException();
      try { return {request:await broker.poll(id,this.proof(req),body.sessionId,body.generation)}; } catch { throw new UnauthorizedException(); }
    }
    @Post(':id/result')
    async result(@Req() req:Request,@Param('id',ParseUUIDPipe) id:string,@Body() body:{sessionId:string;generation:string;requestId:string;result:unknown}) {
      await guardAgent(req); if (!broker || !body || Object.keys(body).sort().join(',') !== 'generation,requestId,result,sessionId') throw new BadRequestException();
      try { await broker.result(id,this.proof(req),body.sessionId,body.generation,body.requestId,body.result); return {ok:true}; } catch { throw new UnauthorizedException(); }
    }
  }
  @Module({ controllers: [DemoController, AccountController, JobsController, WorkerController, ApprovalsController, PluginController, VoiceController, ...pairingControllers, ...(PairingInstructionController ? [PairingInstructionController] : []), ...(broker ? [PairedTransportController] : []), ...(CopilotController ? [CopilotController] : [])] })
  class FleetModule {}
  const app = await NestFactory.create<NestExpressApplication>(FleetModule);
  app.use(securityHeaders());
  const io = attachLive(app.getHttpServer(), verifyOwner);
  if (store) {
    const notify = () => io.emit('jobs:changed');
    voice = new VoiceRoom(store, notify, mode !== 'disabled', approvals, connectors, plugins, pairing && broker ? async name => name === 'paired' ? pairedNamespace(pairing, broker) : undefined : undefined, pairedEvents);
    const quit = supervise(store, mode, notify);
    let pendingExpiry: Promise<void> | undefined;
    const expireApprovals = () => {
      if (!approvals || pendingExpiry) return;
      pendingExpiry = approvals.failExpired().then(n => { if (n) notify(); })
        .catch(() => console.error('Approval expiry failed'))
        .finally(() => { pendingExpiry = undefined; });
    };
    expireApprovals();
    const expiry = setInterval(expireApprovals, 5000);
    expiry.unref();
    stop = async () => { clearInterval(expiry); await Promise.all([quit(), pendingExpiry]); };
  }
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'POST' && (!req.is('application/json') ||
        (req.headers.origin && !['https://' + req.headers.host, 'http://' + req.headers.host].includes(req.headers.origin)))) {
      return res.sendStatus(403);
    }
    next();
  });
  if (verifyOwner) {
    app.use(async (req: Request, res: Response, next: NextFunction) => {
      if (req.method === 'GET' && req.path === '/health') return next();
      const token = req.get('Cf-Access-Jwt-Assertion');
      if (!token) return res.status(401).send('Unauthorized');
      try { if (isAgentRoute(req.method, req.path)) { if (!verifyAgent) return res.status(401).send('Unauthorized'); await verifyAgent(token); } else verifiedOwners.set(req,await verifyOwner(token)); }
      catch (error) {
        if (error instanceof ForbiddenException) return res.status(403).send('Forbidden');
        return res.status(401).send('Unauthorized');
      }
      next();
    });
  }
  if (beforeStatic) app.use(beforeStatic);
  app.useStaticAssets(resolve(__dirname, process.env.FLEET_UI ?? '../../client/dist'));
  return { app, io, broker, pairing, voice };
}
if (require.main === module) void bootstrap();
