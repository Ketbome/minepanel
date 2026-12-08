import { Module } from '@nestjs/common';
import { DockerComposeModule } from 'src/docker-compose/docker-compose.module';
import { ServerManagementModule } from 'src/server-management/server-management.module';
import { UsersModule } from 'src/users/users.module';
import { BedrockBackupsController } from './bedrock-backups.controller';
import { BedrockBackupsService } from './bedrock-backups.service';

@Module({
  imports: [DockerComposeModule, ServerManagementModule, UsersModule],
  controllers: [BedrockBackupsController],
  providers: [BedrockBackupsService],
})
export class BedrockBackupsModule {}
