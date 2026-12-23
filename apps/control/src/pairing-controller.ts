import { Body, Controller, Get, HttpCode, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { PairingStore, type PairingGrant } from './pairing';

type Guard = (request:Request) => Promise<void>;
/** Both callbacks must reject unauthorized requests, including absent credentials. */
export function createPairingControllers(store: PairingStore, verifyOwner: Guard, verifyAgent: Guard) {
  if (typeof verifyOwner !== 'function' || typeof verifyAgent !== 'function') throw Error('Pairing guards required');
  @Controller('api/pairing')
  class OwnerPairingController {
    @Get()
    async list(@Req() req:Request) { await verifyOwner(req); return {pairs:await store.list()}; }
    @Post('preview')
    async preview(@Req() req:Request,@Body() body:{code:string}) { await verifyOwner(req); return store.preview(body?.code); }
    @Post(':id/approve') @HttpCode(204)
    async approve(@Req() req:Request,@Param('id') id:string,@Body() body:{grant:PairingGrant}) { await verifyOwner(req); await store.approve(id,body?.grant); }
    @Post(':id/revoke') @HttpCode(204)
    async revoke(@Req() req:Request,@Param('id') id:string) { await verifyOwner(req); await store.revoke(id); }
  }
  @Controller('api/pairing')
  class AgentPairingController {
    @Post('start')
    async start(@Req() req:Request,@Body() body:{displayName:string;sessionId:string;generation:string;proof:string}) { await verifyAgent(req); return store.start(body); }
    @Post(':id/claim')
    async claim(@Req() req:Request,@Param('id') id:string,@Body() body:{proof:string}) { await verifyAgent(req); return store.claim(id,body?.proof); }
  }
  return {OwnerPairingController,AgentPairingController};
}
