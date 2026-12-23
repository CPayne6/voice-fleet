import {BadRequestException,Body,ConflictException,Controller,ForbiddenException,GatewayTimeoutException,HttpCode,Param,ParseUUIDPipe,Post,Req,ServiceUnavailableException} from '@nestjs/common';
import type {Request} from 'express';
import {SessionConnectorError} from '@fleet/core/dist/session-connector';
import {PairedBroker} from './paired-broker';
import {PairingStore} from './pairing';

type Input={sessionId:string;generation:string;instruction:string;requestId:string};
const valid=(value:unknown,max:number):value is string=>typeof value==='string' && !!value.trim() && value.length<=max && !/[\x00-\x1f\x7f\uD800-\uDFFF]/u.test(value);
/** Owner-only, exact-binding follow-up; a reserved request is never dispatched twice. */
export function createPairingInstructionController(store:PairingStore,broker:PairedBroker,verifyOwner:(req:Request)=>Promise<void>) {
 @Controller('api/pairing')
 class PairingInstructionController {
  @Post(':id/instructions') @HttpCode(200)
  async send(@Req() req:Request,@Param('id',ParseUUIDPipe) id:string,@Body() body:Input) {
   await verifyOwner(req);
   const origin=req.get('Origin'),host=req.get('Host');
   if(!origin||!host||!['https://'+host,'http://'+host].includes(origin)||!req.is('application/json'))throw new ForbiddenException();
   if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).sort().join(',')!=='generation,instruction,requestId,sessionId'||!valid(body.sessionId,200)||!valid(body.generation,200)||!valid(body.instruction,2000)||typeof body.requestId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(body.requestId))throw new BadRequestException();
   if(!await store.reserveInstruction(id,body.sessionId,body.generation,body.requestId))throw new ConflictException('Request unavailable');
   const row=(await store.list()).find(item=>item.id===id&&item.status==='claimed'&&item.grant==='followup'&&item.sessionId===body.sessionId&&item.generation===body.generation);
   if(!row)throw new ConflictException('Request unavailable');
   try {
    const result=await broker.connector({id:row.id,sessionId:row.sessionId,generation:row.generation,grant:'followup'},row.displayName).sendFollowUp(row.sessionId,{message:body.instruction,idempotencyKey:body.requestId,expectedGeneration:row.generation});
    const current=(await store.list()).some(item=>item.id===id&&item.status==='claimed'&&item.grant==='followup'&&item.sessionId===body.sessionId&&item.generation===body.generation);
    if(!current)throw new ConflictException('Request unavailable');
    if(!('response' in result)||!valid(result.response,500))throw new ServiceUnavailableException('A reply is unavailable');
    return {sessionId:body.sessionId,generation:body.generation,requestId:body.requestId,reply:result.response};
   } catch(error) {
    if(error instanceof ConflictException||error instanceof ServiceUnavailableException)throw error;
    if(error instanceof SessionConnectorError && error.code==='timeout')throw new GatewayTimeoutException('Reply timed out');
    throw new ConflictException('Request unavailable');
   }
  }
 }
 return PairingInstructionController;
}
