import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DockerComposeModule } from 'src/docker-compose/docker-compose.module';
import { ServerManagementModule } from 'src/server-management/server-management.module';
import { UsersModule } from 'src/users/users.module';
import { ItemDeliveriesController } from './item-deliveries.controller';
import { ItemDeliveriesService } from './item-deliveries.service';
import { ItemDelivery } from './item-delivery.entity';

@Module({
  imports: [TypeOrmModule.forFeature([ItemDelivery]), DockerComposeModule, ServerManagementModule, UsersModule],
  providers: [ItemDeliveriesService],
  controllers: [ItemDeliveriesController],
})
export class ItemDeliveriesModule {}
