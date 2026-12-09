import { Controller, Delete, Get, HttpCode, Param, Post, Request } from '@nestjs/common';
import { PayloadToken } from 'src/auth/models/token.model';
import { UsersService } from 'src/users/services/users.service';
import { AccessControlService } from 'src/users/services/access-control.service';
import { AuditLogService } from 'src/users/services/audit-log.service';
import { BedrockBackupsService } from './bedrock-backups.service';

@Controller('servers/:id/backups/bedrock')
export class BedrockBackupsController {
  constructor(
    private readonly backups: BedrockBackupsService,
    private readonly users: UsersService,
    private readonly access: AccessControlService,
    private readonly audit: AuditLogService,
  ) {}

  @Get()
  async list(@Request() req: { user: PayloadToken }, @Param('id') id: string) {
    const actor = await this.users.getRequestUser(req.user);
    this.access.assertServerFiles(actor, id, this.access.canUsePermission(actor, 'useServerFiles'));
    return this.backups.list(id);
  }

  @Post()
  async create(@Request() req: { user: PayloadToken }, @Param('id') id: string) {
    const actor = await this.users.getRequestUser(req.user);
    this.access.assertServerFiles(actor, id, true);
    const snapshot = await this.backups.create(id);
    await this.audit.record({ actorUserId: actor.id, actorUsername: actor.username, category: 'server', serverId: id, action: 'create_bedrock_backup', summary: 'Created Bedrock world backup', metadata: { snapshotId: snapshot.id } });
    return snapshot;
  }

  @Delete(':snapshotId')
  @HttpCode(204)
  async remove(@Request() req: { user: PayloadToken }, @Param('id') id: string, @Param('snapshotId') snapshotId: string) {
    const actor = await this.users.getRequestUser(req.user);
    this.access.assertServerFiles(actor, id, true);
    await this.backups.remove(id, snapshotId);
    await this.audit.record({ actorUserId: actor.id, actorUsername: actor.username, category: 'server', serverId: id, action: 'delete_bedrock_backup', summary: 'Deleted Bedrock world snapshot', metadata: { snapshotId } });
  }

  @Post(':snapshotId/restore')
  async restore(@Request() req: { user: PayloadToken }, @Param('id') id: string, @Param('snapshotId') snapshotId: string) {
    const actor = await this.users.getRequestUser(req.user);
    this.access.assertIsAdmin(actor);
    this.access.assertServerFiles(actor, id, true);
    const result = await this.backups.restore(id, snapshotId);
    await this.audit.record({ actorUserId: actor.id, actorUsername: actor.username, category: 'server', serverId: id, action: 'restore_bedrock_backup', summary: 'Restored Bedrock world backup', metadata: { snapshotId } });
    return result;
  }
}
