import {BadRequestException,Body,Controller,Get,Param,Post,Query,Redirect,Req,UnauthorizedException} from '@nestjs/common';
import type {Request} from 'express';import {CopilotService} from './copilot-service';import type {Owner} from './copilot-store';
/** Resolver must return only a verified owner identity; no anonymous or agent access. */
export function createCopilotController(service:CopilotService,resolveOwner:(request:Request)=>Owner|undefined){
 if(typeof resolveOwner!=='function')throw Error('Owner resolver required');
 @Controller('api/copilot')
 class CopilotController {
  owner(req:Request){const owner=resolveOwner(req);if(!owner)throw new UnauthorizedException();return owner;}
  async perform<T>(action:()=>Promise<T>):Promise<T>{try{return await action();}catch(error){if(error instanceof UnauthorizedException)throw error;throw new BadRequestException('Request unavailable');}}
  @Post('connect') connect(@Req() req:Request){return this.perform(()=>service.begin(this.owner(req)));}
  @Get('callback') @Redirect('/login.html?copilot=connected',303) async callback(@Req() req:Request,@Query('state') state:string,@Query('code') code:string){await this.perform(()=>service.callback(this.owner(req),state,code));}
  @Get('accounts') accounts(@Req() req:Request){return this.perform(()=>service.accounts(this.owner(req)));}
  @Post('accounts/:id/disconnect') disconnect(@Req() req:Request,@Param('id') id:string){return this.perform(()=>{if(!/^\d{1,15}$/.test(id))throw new BadRequestException();return service.disconnect(this.owner(req),Number(id));});}
  @Get('repositories') repositories(@Req() req:Request,@Query('accountId') accountId:string){return this.perform(()=>{if(!/^\d{1,15}$/.test(accountId))throw new BadRequestException();return service.repositories(this.owner(req),Number(accountId));});}
  @Get('repositories/selected') bindings(@Req() req:Request){return this.perform(()=>service.bindings(this.owner(req)));}
  @Post('repositories/select') select(@Req() req:Request,@Body() body:{accountId:number;installationId:number;repositoryId:number;consent:boolean}){return this.perform(()=>service.select(this.owner(req),body));}
  @Get('tasks') tasks(@Req() req:Request,@Query('bindingId') bindingId:string){return this.perform(()=>service.tasks(this.owner(req),bindingId));}
  @Post('tasks') start(@Req() req:Request,@Body() body:{bindingId:string;prompt:string;baseRef:string;idempotencyKey:string;consent:boolean}){return this.perform(()=>service.start(this.owner(req),body));}
  @Post('repositories/:id/revoke') revoke(@Req() req:Request,@Param('id') id:string){return this.perform(()=>service.revoke(this.owner(req),id));}
 }
 return CopilotController;
}
