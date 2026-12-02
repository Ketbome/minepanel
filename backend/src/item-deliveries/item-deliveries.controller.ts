import { Body, Controller, Get, Param, Post, Query, Request, UseGuards, ValidationPipe } from '@nestjs/common';
import { IsString, Matches, MaxLength } from 'class-validator';
import { JwtAuthGuard } from 'src/auth/guards/auth.guard';
import { AccessControlService } from 'src/users/services/access-control.service';
import { UsersService } from 'src/users/services/users.service';
import { ItemDeliveriesService } from './item-deliveries.service';

class QueueItemDto {
  @Matches(/^[a-f0-9]{32}$/) requestId: string;
  @IsString() @MaxLength(1024) command: string;
}

class PlayerFilter {
  @Matches(/^[A-Za-z0-9_]{1,16}$/) player: string;
}

const validate = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

@Controller('servers/:serverId/item-deliveries')
@UseGuards(JwtAuthGuard)
export class ItemDeliveriesController {
  constructor(private readonly deliveries: ItemDeliveriesService, private readonly users: UsersService, private readonly access: AccessControlService) {}

  @Post()
  async enqueue(@Request() req, @Param('serverId') serverId: string, @Body(validate) body: QueueItemDto) {
    const user = await this.users.getRequestUser(req.user);
    this.access.assertUseConsole(user, serverId);
    return this.deliveries.enqueue(serverId, user.id, body.requestId, body.command);
  }

  @Get()
  async list(@Request() req, @Param('serverId') serverId: string, @Query(validate) query: PlayerFilter) {
    const user = await this.users.getRequestUser(req.user);
    this.access.assertUseConsole(user, serverId);
    return this.deliveries.list(serverId, query.player);
  }
}
